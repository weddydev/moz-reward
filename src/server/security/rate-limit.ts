import "server-only";
import { randomUUID } from "node:crypto";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { createRedis } from "@/server/jobs/connection";
import { log } from "@/server/log";
import { ipBucket } from "./ip-bucket";
import type { Redis } from "ioredis";

/**
 * Redis sliding-window rate limiter (P0-05, SECURITY §6). One sorted set per key holds the timestamps of the
 * accepted hits inside the window; a Lua script trims, counts and records atomically, so concurrent requests
 * can't overshoot. Blocked attempts are not recorded (hammering doesn't extend a lockout). Keys expire with
 * the window.
 *
 * Redis down: every caller states `onError` (logged at error level either way): "open" where an outage must
 * not lock users out, "closed" where abuse is costlier than availability (auth, money).
 */
export type LimitResult = { ok: boolean; remaining: number; resetAt: Date; degraded?: true };
export type LimitOptions = {
  key: string;
  max: number;
  windowSec: number;
  /** Injectable clock (ms) for deterministic tests. */
  now?: number;
  /** Redis down: always stated (SECURITY §14: never a default). "closed" for auth and money. */
  onError: "open" | "closed";
};

// KEYS[1] zset; ARGV: now, windowMs, max, member. Returns {ok(0|1), count after, oldest score}.
const SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
local ok = 0
if count < max then
  redis.call('ZADD', key, now, ARGV[4])
  count = count + 1
  ok = 1
end
redis.call('PEXPIRE', key, window)
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')[2] or now
return {ok, count, tonumber(oldest)}
`;

export type Limiter = (opts: LimitOptions) => Promise<LimitResult>;

/**
 * The limiter's own deadline for a verdict (C-302, KI-324; H-82 option a). Not ioredis's `commandTimeout`: that
 * timer runs in the event loop's timers phase, before the poll phase reads a reply that arrived while the loop was
 * stalled, so a healthy Redis lost to a busy server and fail-closed actions refused. Here the timer only defers the
 * verdict by one turn (`setImmediate`, after the poll phase): a reply already in the socket wins; Redis that has
 * not answered still gets the caller's `onError` verdict at ~750 ms. The connection's own 10 s `commandTimeout`
 * is a backstop that bounds queued commands when Redis hangs (jobs/connection.ts).
 */
export const LIMIT_DEADLINE_MS = 750;

type Settled<T> =
  { kind: "reply"; value: T } | { kind: "error"; err: unknown } | { kind: "deadline" };

/** `p`'s outcome, or "deadline" once `ms` has passed and one more loop turn brought no reply. Never rejects. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<Settled<T>> {
  return new Promise((resolve) => {
    let done = false;
    let immediate: NodeJS.Immediate | undefined;
    const finish = (s: Settled<T>): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (immediate) clearImmediate(immediate);
      resolve(s);
    };
    const timer = setTimeout(() => {
      immediate = setImmediate(() => {
        finish({ kind: "deadline" });
      });
    }, ms);
    // Both handlers attached: a rejection after the verdict is never an unhandled rejection.
    p.then(
      (value) => {
        finish({ kind: "reply", value });
      },
      (err: unknown) => {
        finish({ kind: "error", err });
      },
    );
  });
}

export function createLimiter(redis: Redis, deadlineMs = LIMIT_DEADLINE_MS): Limiter {
  return async ({ key, max, windowSec, now = Date.now(), onError }) => {
    const windowMs = windowSec * 1000;
    const zkey = `${env().REDIS_KEY_PREFIX}rl:${key}`;
    const member = `${String(now)}:${randomUUID()}`;
    const scope = key.split(":")[0];
    const reply = redis.eval(SCRIPT, 1, zkey, now, windowMs, max, member) as Promise<
      [number, number, number]
    >;
    const settled = await withDeadline(reply, deadlineMs);
    if (settled.kind === "reply") {
      const [ok, count, oldest] = settled.value;
      return {
        ok: ok === 1,
        remaining: Math.max(0, max - count),
        resetAt: new Date(oldest + windowMs),
      };
    }
    if (settled.kind === "error") {
      log().error(
        { err: settled.err, limiterKey: scope, onError, reason: "redis" },
        "rate limiter unavailable",
      );
    } else {
      log().error(
        { limiterKey: scope, onError, reason: "deadline", deadlineMs },
        "rate limiter unavailable",
      );
      // The command may still run late. A refused attempt must not be recorded (a lockout never grows from
      // blocked tries): if the late write admitted it, take its unique member back out. Admitted ("open")
      // attempts stay counted.
      if (onError === "closed")
        reply.then(
          ([ok]) => {
            if (ok === 1) redis.zrem(zkey, member).catch(() => undefined);
          },
          () => undefined,
        );
    }
    return {
      ok: onError === "open",
      remaining: 0,
      resetAt: new Date(now + windowMs),
      degraded: true,
    };
  };
}

const state = ((
  globalThis as { __mozLimiter?: { redis?: Redis; ratelimit?: Redis; limiter?: Limiter } }
).__mozLimiter ??= {});

/** The `limiter` connection for guards, grants and markers (short queue while connecting, 750 ms command deadline). */
export function limiterRedis(): Redis {
  state.redis ??= createRedis("limiter");
  return state.redis;
}

/** The shared limiter's own `ratelimit` connection (10 s command backstop). A "Redis down" test fails this one too. */
export function ratelimitRedis(): Redis {
  state.ratelimit ??= createRedis("ratelimit");
  return state.ratelimit;
}

/** Shared limiter on its own `ratelimit` connection (verdict at LIMIT_DEADLINE_MS). */
export const limit: Limiter = (opts) => {
  state.limiter ??= createLimiter(ratelimitRedis());
  return state.limiter(opts);
};

/** Redis key for limiter-owned state, under the same prefix as the limits. */
export const limiterKey = (key: string): string => `${env().REDIS_KEY_PREFIX}rl:${key}`;

export async function closeLimiter(): Promise<void> {
  const conns = [state.redis, state.ratelimit];
  delete state.redis;
  delete state.ratelimit;
  delete state.limiter;
  await Promise.allSettled(conns.flatMap((c) => (c ? [c.quit()] : [])));
}

/** Per-IP key. Get the IP from `clientIp()` (never straight from X-Forwarded-For); IPv6 keys on its /64. */
export const ipKey = (scope: string, ip: string): string => `${scope}:ip:${ipBucket(ip)}`;
/** Per-user (or per-email, normalised by the caller) key. */
export const userKey = (scope: string, id: string): string => `${scope}:user:${id}`;

/**
 * `clientIp()` results that are not a real address. "local": no trusted proxy (local/test only; env.ts refuses
 * TRUSTED_PROXY=none in staging/production), so every request shares it and per-IP limits are skipped there.
 * "unknown": a trusted proxy is configured but sent no valid address.
 */
export const LOCAL_IP = "local";
export const UNKNOWN_IP = "unknown";
/** An unknown client IP shares one bucket with this fraction of the per-IP allowance (SECURITY §6). */
export const UNKNOWN_IP_DIVISOR = 4;

/**
 * Per-IP limit for `ip` (SECURITY §6): a real address gets its own bucket; every "unknown" request shares one
 * strict bucket (a quarter of the allowance, at least 1), so a missing address is never a bypass. Returns
 * null for "local" — callers skip the per-IP limit there.
 */
export function ipLimit(
  scope: string,
  ip: string,
  spec: { max: number; windowSec: number },
): Pick<LimitOptions, "key" | "max" | "windowSec"> | null {
  if (ip === LOCAL_IP) return null;
  if (ip === UNKNOWN_IP) {
    return {
      key: ipKey(scope, UNKNOWN_IP),
      max: Math.max(1, Math.floor(spec.max / UNKNOWN_IP_DIVISOR)),
      windowSec: spec.windowSec,
    };
  }
  return { key: ipKey(scope, ip), ...spec };
}

export const retryAfterSec = (r: LimitResult): number =>
  Math.max(1, Math.ceil((r.resetAt.getTime() - Date.now()) / 1000));

/** How long a client is asked to wait when a fail-closed limit can't reach Redis. */
export const UNAVAILABLE_RETRY_SEC = 60;

/**
 * For server actions: throws RATE_LIMITED (429) over the limit, and UNAVAILABLE (friendly 503 + Retry-After)
 * when Redis is down and the limit fails closed (`onError: "closed"`: auth and money, ENGINEERING §5).
 * `limiter` is injectable so tests can point it at a dead Redis.
 */
export async function limitOrThrow(
  opts: LimitOptions,
  limiter: Limiter = limit,
): Promise<LimitResult> {
  const result = await limiter(opts);
  if (!result.ok && result.degraded) {
    throw new AppError("UNAVAILABLE", undefined, undefined, {
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  }
  if (!result.ok) {
    const wait = retryAfterSec(result);
    throw new AppError(
      "RATE_LIMITED",
      `Too many attempts. Please try again in ${humanWait(wait)}.`,
      undefined,
      { retryAfterSec: wait },
    );
  }
  return result;
}

/** For route handlers: a 429 with Retry-After. */
export function tooManyRequests(result: LimitResult): Response {
  return Response.json(
    { error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again later." } },
    { status: 429, headers: { "Retry-After": String(retryAfterSec(result)) } },
  );
}

/** "a minute", "5 minutes", "2 hours" — for user-facing wait messages. */
export function humanWait(sec: number): string {
  const min = Math.ceil(sec / 60);
  if (min <= 1) return "a minute";
  if (min < 60) return `${String(min)} minutes`;
  const hours = Math.ceil(min / 60);
  return hours === 1 ? "an hour" : `${String(hours)} hours`;
}
