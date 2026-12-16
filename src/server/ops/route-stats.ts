import "server-only";
import { open, stat } from "node:fs/promises";
import { ROUTE_PATTERNS } from "@/lib/route-patterns.generated";
import {
  HIST_SIZE,
  type MinuteStats,
  type RouteSummary,
  addSample,
  compileRoutes,
  parseAccessLine,
  routeKey,
  summarise,
} from "@/lib/route-stats";
import { env } from "@/server/env";
import { createLogThrottle } from "@/server/jobs/log-throttle";
import { log } from "@/server/log";
import { limiterRedis } from "@/server/security/rate-limit";
import type { Redis } from "ioredis";

/**
 * P5-12 (C-305, ARCHITECTURE §11): the worker tails Caddy's access log once a minute and keeps per-route minute
 * buckets in redis-queue (never evicted; ~3 h of keys, a few KB each). The System page reads the last hour.
 *
 * - Where it reads: the byte offset and the file's inode live in Redis. A smaller file or a new inode means
 *   Caddy rolled the log, so reading starts again at 0 (lines written to the old file between our last read and
 *   the roll are lost: at most a minute of samples, accepted for a dashboard). A first run starts near the end.
 * - Bounded: at most MAX_READ_BYTES per tick; a longer backlog is caught up over the next ticks.
 * - Exact once per line as far as Redis goes: the counts and the new offset are written in one MULTI.
 * - No log file (local, test, or before the first request) → nothing to do.
 */
export const ACCESS_LOG_FILE = "/var/log/caddy/access.log";
export const ROUTE_STATS_INTERVAL_MS = 60_000;
export const STATS_WINDOW_MIN = 60;
export const MAX_READ_BYTES = 4 * 1024 * 1024;
/** Minute buckets older than this are neither written nor kept. */
const KEEP_MIN = 180;

const prefix = (): string => `${env().REDIS_KEY_PREFIX}route-stats:`;
export const minuteKey = (minute: number): string => `${prefix()}m:${minute}`;
export const offsetKey = (): string => `${prefix()}offset`;

type ReadState = { ino: number; offset: number; at: number };

function parseState(raw: string | null): ReadState | null {
  const m = raw ? /^(\d+):(\d+):(\d+)$/.exec(raw) : null;
  return m ? { ino: Number(m[1]), offset: Number(m[2]), at: Number(m[3]) } : null;
}

let routeOf: ((path: string) => string) | null = null;
const route = (path: string): string => (routeOf ??= compileRoutes(ROUTE_PATTERNS))(path);

export type IngestResult =
  | { status: "no-log" }
  | { status: "ok"; bytes: number; samples: number; skipped: number; rolled: boolean };

/** Reads the access log from the stored offset and adds its lines to the minute buckets. */
export async function ingestAccessLog(
  opts: { file?: string; redis?: Redis; now?: Date; host?: string | null; maxBytes?: number } = {},
): Promise<IngestResult> {
  const file = opts.file ?? ACCESS_LOG_FILE;
  const maxBytes = opts.maxBytes ?? MAX_READ_BYTES;
  const redis = opts.redis ?? limiterRedis();
  const now = opts.now ?? new Date();
  const host = opts.host === undefined ? new URL(env().APP_URL).hostname : opts.host;

  let st;
  try {
    st = await stat(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { status: "no-log" };
    throw err;
  }
  const size = st.size;
  const ino = st.ino;
  const state = parseState(await redis.get(offsetKey()));
  const rolled = state !== null && (state.ino !== ino || state.offset > size);
  const firstRun = state === null;
  const start = firstRun ? Math.max(0, size - maxBytes) : rolled ? 0 : state.offset;

  let consumed = 0;
  let text = "";
  if (start < size) {
    const length = Math.min(size - start, maxBytes);
    const buf = Buffer.alloc(length);
    const fh = await open(file, "r");
    try {
      await fh.read(buf, 0, length, start);
    } finally {
      await fh.close();
    }
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl >= 0) {
      consumed = lastNl + 1;
      text = buf.subarray(0, consumed).toString("utf8");
    } else if (length === maxBytes) {
      consumed = length; // one line longer than the read window: skipped, never re-read forever
    }
    // A first run starting mid-file drops its first (partial) line.
    if (firstRun && start > 0) text = text.slice(text.indexOf("\n") + 1);
  }

  const nowMinute = Math.floor(now.getTime() / 60_000);
  const byMinute = new Map<number, MinuteStats>();
  let samples = 0;
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    const entry = parseAccessLine(line, host);
    const minute = entry ? Math.floor(entry.tsMs / 60_000) : NaN;
    if (!entry || minute < nowMinute - KEEP_MIN || minute > nowMinute + 1) {
      skipped++;
      continue;
    }
    let m = byMinute.get(minute);
    if (!m) byMinute.set(minute, (m = {}));
    addSample(m, routeKey(entry.method, route(entry.path)), entry.status, entry.durationMs);
    samples++;
  }

  const tx = redis.multi();
  for (const [minute, stats] of byMinute) {
    const key = minuteKey(minute);
    for (const [r, cell] of Object.entries(stats)) {
      tx.hincrby(key, `${r}|c`, cell.count);
      if (cell.errors > 0) tx.hincrby(key, `${r}|e`, cell.errors);
      cell.hist.forEach((v, i) => {
        if (v > 0) tx.hincrby(key, `${r}|h${i}`, v);
      });
    }
    tx.expireat(key, (minute + KEEP_MIN) * 60);
  }
  tx.set(offsetKey(), `${ino}:${start + consumed}:${now.getTime()}`, "EX", 7 * 24 * 60 * 60);
  const replies = await tx.exec();
  const failed = replies?.find(([err]) => err !== null);
  if (!replies || failed) throw failed?.[0] ?? new Error("route stats not stored");
  return { status: "ok", bytes: consumed, samples, skipped, rolled };
}

function decodeMinute(hash: Record<string, string>): MinuteStats {
  const out: MinuteStats = {};
  for (const [field, value] of Object.entries(hash)) {
    const sep = field.lastIndexOf("|");
    if (sep <= 0) continue;
    const r = field.slice(0, sep);
    const kind = field.slice(sep + 1);
    const n = Number(value);
    if (!Number.isFinite(n)) continue;
    const cell = (out[r] ??= { count: 0, errors: 0, hist: new Array<number>(HIST_SIZE).fill(0) });
    if (kind === "c") cell.count = n;
    else if (kind === "e") cell.errors = n;
    else if (/^h\d+$/.test(kind)) {
      const i = Number(kind.slice(1));
      if (i < HIST_SIZE) cell.hist[i] = n;
    }
  }
  return out;
}

export type RouteStatsView = { rows: RouteSummary[]; lastReadAt: Date | null };

/** The last hour per route (the current minute included), and when the worker last read the log. */
export async function readRouteStats(
  opts: { redis?: Redis; now?: Date } = {},
): Promise<RouteStatsView> {
  const redis = opts.redis ?? limiterRedis();
  const nowMinute = Math.floor((opts.now ?? new Date()).getTime() / 60_000);
  const pipe = redis.pipeline();
  for (let i = 0; i < STATS_WINDOW_MIN; i++) pipe.hgetall(minuteKey(nowMinute - i));
  pipe.get(offsetKey());
  const replies = (await pipe.exec()) ?? [];
  const minutes: MinuteStats[] = [];
  for (const [err, value] of replies.slice(0, STATS_WINDOW_MIN)) {
    if (err) throw err;
    minutes.push(decodeMinute((value ?? {}) as Record<string, string>));
  }
  const state = parseState((replies.at(-1)?.[1] as string | null | undefined) ?? null);
  return {
    rows: summarise(minutes, STATS_WINDOW_MIN),
    lastReadAt: state ? new Date(state.at) : null,
  };
}

const throttle = createLogThrottle({ windowMs: 60 * 60_000 });

/** Starts the minute timer in the worker (first run at once). Ticks never overlap; `stop` waits for one. */
export function startRouteStats(opts: { intervalMs?: number; file?: string } = {}): {
  stop(): Promise<void>;
} {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const run = (): void => {
    if (running || stopped) return;
    running = ingestAccessLog(opts.file === undefined ? {} : { file: opts.file })
      .catch((err: unknown) => {
        const code = (err as NodeJS.ErrnoException).code ?? "error";
        throttle(`route-stats:${code}`, (repeated) => {
          log().warn({ err, repeated }, "route stats: access log not read");
        });
      })
      .finally(() => {
        running = null;
      });
  };
  run();
  const timer = setInterval(run, opts.intervalMs ?? ROUTE_STATS_INTERVAL_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
