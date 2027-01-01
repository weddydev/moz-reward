import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { publicScope } from "@/server/authz/scope";
import { cacheRedis } from "@/server/cache";
import { env } from "@/server/env";
import { withScope } from "@/server/repos/_base";
import { limiterRedis, ratelimitRedis } from "@/server/security/rate-limit";
import type { Redis } from "ioredis";

/**
 * Health endpoints (P0-13, ARCHITECTURE §11):
 *  - `/api/health/live`: the process answers. Public, no I/O; the release in `x-app-release` is its only detail.
 *  - `/api/health/ready`: this web process can serve (Postgres and redis-queue answer, on both the `limiter`
 *    and the shared limiter's own `ratelimit` connection). Used by deploys and UptimeRobot, and by Caddy as
 *    `?for=caddy` (below); 503 takes the container out of rotation. KI-238: probing `ratelimit` here also opens it before the replica takes traffic, so a fresh
 *    replica's first auth request doesn't pay its TLS connect inside the 750 ms verdict deadline (fail closed). The worker is *not* part of it: a stopped worker must
 *    not take the web down.
 *  - `/api/health/ready?for=caddy` (KI-292): the same until this process has been ready once; from then on only
 *    Postgres counts. redis-queue is shared, so its restart took both replicas out and every page waited 10 s for
 *    Caddy's 503, also those whose limits fail open. In rotation the app answers by itself (SECURITY §6: auth and
 *    money refuse with 503, public reads go on).
 *  - `/api/health/worker`: the worker's health monitor ticked within 3 min (UptimeRobot, P0-15).
 * Everyone gets the status only. The per-check detail (latencies, cache, worker age) needs
 * `Authorization: Bearer <HEALTH_TOKEN>` (hasHealthToken); without HEALTH_TOKEN there is no detail at all. Results are
 * memoised for 2 s per process, so a flood of probes costs at most one DB and three Redis round trips per 2 s.
 */
type Check = { ok: boolean; ms: number };
export type ReadyReport = {
  ok: boolean;
  workerOk: boolean;
  checks: {
    db: Check;
    redis: Check;
    ratelimit: Check;
    cache: Check;
    worker: { ok: boolean; ageSec: number | null };
  };
};

export type ReadyDeps = {
  db?: () => Promise<unknown>;
  redis?: () => Redis;
  ratelimit?: () => Redis;
  cache?: () => Redis;
  now?: () => number;
};

const TIMEOUT_MS = 1_500;
const MEMO_MS = 2_000;
const WORKER_STALE_SEC = 180;
const HEALTH_SCOPE = publicScope("health check: SELECT 1, no table read");

async function probe(run: () => Promise<unknown>): Promise<Check> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("timeout"));
        }, TIMEOUT_MS);
      }),
    ]);
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(timer);
  }
}

/** Same key as src/server/jobs/health-monitor.ts `monitorKey` (kept here so the web never imports jobs). */
const monitorKey = (): string => `${env().REDIS_KEY_PREFIX}health:monitor`;

export async function checkReady(deps: ReadyDeps = {}): Promise<ReadyReport> {
  const redis = deps.redis ?? limiterRedis;
  const ratelimit = deps.ratelimit ?? ratelimitRedis;
  const cache = deps.cache ?? cacheRedis;
  const now = deps.now ?? Date.now;
  const db = deps.db ?? (() => withScope(HEALTH_SCOPE, (q) => q.execute(sql`SELECT 1`)));
  let workerAt: string | null = null;
  const [dbCheck, redisCheck, ratelimitCheck, cacheCheck] = await Promise.all([
    probe(db),
    probe(async () => {
      workerAt = await redis().get(monitorKey());
    }),
    probe(() => ratelimit().ping()),
    probe(() => cache().ping()),
  ]);
  const at = workerAt as string | null;
  const ageSec = at ? Math.max(0, Math.floor((now() - Date.parse(at)) / 1000)) : null;
  const workerOk = ageSec !== null && ageSec <= WORKER_STALE_SEC;
  return {
    ok: dbCheck.ok && redisCheck.ok && ratelimitCheck.ok,
    workerOk,
    checks: {
      db: dbCheck,
      redis: redisCheck,
      ratelimit: ratelimitCheck,
      cache: cacheCheck,
      worker: { ok: workerOk, ageSec },
    },
  };
}

let cached: { at: number; report: Promise<ReadyReport> } | undefined;

function memoisedReady(): Promise<ReadyReport> {
  const t = Date.now();
  if (cached && t - cached.at < MEMO_MS) return cached.report;
  cached = { at: t, report: checkReady() };
  return cached.report;
}

/**
 * Whether the request carries the health token as `Authorization: Bearer <token>` (proxies redact that header in
 * access logs; a custom header would be logged in clear). Compared as SHA-256 digests in constant time, so
 * neither the content nor the length leaks. No token configured = never.
 */
export function hasHealthToken(
  request: Request,
  expected: string | undefined = env().HEALTH_TOKEN,
): boolean {
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!expected || !given) return false;
  const digest = (v: string): Buffer => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** Whether this process has ever been ready (`?for=caddy` above). */
export type ReadySeen = { ready: boolean };
const readySeen: ReadySeen = { ready: false };

const NO_STORE = { "cache-control": "no-store" } as const;

/**
 * `release` (the image's commit) goes out as `x-app-release`, so a deploy's smoke can prove through the public
 * hostname that the new version is the one answering. The repository is public, so the commit leads to the exact
 * lockfile; accepted because that code is public anyway and nothing secret follows from it (DECISIONS 1 Jan).
 */
export function liveResponse(release: string | undefined = env().APP_RELEASE): Response {
  return Response.json(
    { status: "ok" },
    { headers: { ...NO_STORE, ...(release ? { "x-app-release": release } : {}) } },
  );
}

export async function readyResponse(
  request: Request,
  report: () => Promise<ReadyReport> = memoisedReady,
  token: string | undefined = env().HEALTH_TOKEN,
  seen: ReadySeen = readySeen,
): Promise<Response> {
  const r = await report();
  if (r.ok) seen.ready = true;
  const forCaddy = new URL(request.url).searchParams.get("for") === "caddy";
  const ok = r.ok || (forCaddy && seen.ready && r.checks.db.ok);
  const status = ok ? "ok" : "fail";
  const body = hasHealthToken(request, token) ? { status, checks: r.checks } : { status };
  return Response.json(body, { status: ok ? 200 : 503, headers: NO_STORE });
}

export async function workerResponse(
  report: () => Promise<ReadyReport> = memoisedReady,
): Promise<Response> {
  const r = await report();
  return Response.json(
    { status: r.workerOk ? "ok" : "fail" },
    { status: r.workerOk ? 200 : 503, headers: NO_STORE },
  );
}
