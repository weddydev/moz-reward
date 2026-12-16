/**
 * P5-12 (C-305, ARCHITECTURE §11): request rate, p95 latency and error rate per route for the admin System
 * page, built from Caddy's access log. Pure rules; the worker job that tails the log and keeps minute buckets
 * in redis-queue is `src/server/ops/route-stats.ts`.
 *
 * Privacy: Caddy already drops query strings, headers and client IPs (infra/caddy/common.caddy). Here a path is
 * reduced to its route pattern before anything is stored, so ids, shop codes and tokens in a path never reach
 * the stats; a path that matches no route is "(other)" or "(static)", never itself.
 */

/** Upper bounds (ms) of the latency buckets; one more bucket after the last holds everything slower. */
export const LATENCY_BOUNDS_MS = [
  5, 10, 25, 50, 100, 150, 250, 400, 600, 1_000, 1_500, 2_500, 4_000, 7_000, 15_000, 30_000,
] as const;
export const HIST_SIZE = LATENCY_BOUNDS_MS.length + 1;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export const routeKey = (method: string, route: string): string => {
  const m = method.toUpperCase();
  return `${METHODS.has(m) ? m : "OTHER"} ${route}`;
};

type Seg = { kind: "static"; name: string } | { kind: "dynamic" | "catchAll" | "optionalCatchAll" };
type Compiled = { pattern: string; segs: Seg[] };

const RANK = { end: -1, static: 0, dynamic: 1, catchAll: 2, optionalCatchAll: 3 } as const;

function compile(pattern: string): Compiled {
  const segs = pattern
    .split("/")
    .filter(Boolean)
    .map((s): Seg => {
      if (s.startsWith("[[...")) return { kind: "optionalCatchAll" };
      if (s.startsWith("[...")) return { kind: "catchAll" };
      if (s.startsWith("[")) return { kind: "dynamic" };
      return { kind: "static", name: s };
    });
  return { pattern, segs };
}

/** Next's precedence: at the first place two patterns differ, static beats dynamic beats catch-all. */
function bySpecificity(a: Compiled, b: Compiled): number {
  const n = Math.max(a.segs.length, b.segs.length);
  for (let i = 0; i < n; i++) {
    const ra = RANK[a.segs[i]?.kind ?? "end"];
    const rb = RANK[b.segs[i]?.kind ?? "end"];
    if (ra !== rb) return ra - rb;
  }
  return a.pattern.localeCompare(b.pattern);
}

function matches(c: Compiled, parts: string[]): boolean {
  for (let i = 0; i < c.segs.length; i++) {
    const seg = c.segs[i];
    if (!seg) return false;
    if (seg.kind === "optionalCatchAll") return true;
    if (seg.kind === "catchAll") return parts.length > i;
    const part = parts[i];
    if (part === undefined) return false;
    if (seg.kind === "static" && seg.name !== part) return false;
  }
  return parts.length === c.segs.length;
}

/** Returns path → route pattern for the given patterns (Next syntax). */
export function compileRoutes(patterns: readonly string[]): (path: string) => string {
  const compiled = patterns.map(compile).sort(bySpecificity);
  return (rawPath: string): string => {
    const path = rawPath.split(/[?#]/, 1)[0] ?? "/";
    if (path.startsWith("/_next/static/")) return "/_next/static";
    if (path === "/_next/image") return "/_next/image";
    if (path.startsWith("/_next/")) return "/_next";
    const parts = path.split("/").filter(Boolean);
    for (const c of compiled) if (matches(c, parts)) return c.pattern;
    return (parts.at(-1) ?? "").includes(".") ? "(static)" : "(other)";
  };
}

export type AccessEntry = {
  tsMs: number;
  method: string;
  path: string;
  status: number;
  durationMs: number;
};

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * One line of Caddy's JSON access log → the fields the stats need, or null for anything else (another
 * logger, another host, a malformed line). `host` null keeps every host.
 */
export function parseAccessLine(line: string, host: string | null): AccessEntry | null {
  if (!line.startsWith("{")) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const o = obj(raw);
  const req = obj(o?.request);
  if (!o || !req) return null;
  if (typeof o.logger !== "string" || !o.logger.startsWith("http.log.access")) return null;
  const { ts, status, duration } = o;
  const { uri, method } = req;
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599)
    return null;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) return null;
  if (typeof uri !== "string" || !uri.startsWith("/")) return null;
  if (typeof method !== "string" || method.length === 0) return null;
  if (host !== null) {
    const h = typeof req.host === "string" ? req.host.toLowerCase().replace(/:\d+$/, "") : "";
    if (h !== host.toLowerCase()) return null;
  }
  return {
    tsMs: Math.round(ts * 1000),
    method,
    path: uri,
    status,
    durationMs: Math.round(duration * 10_000) / 10,
  };
}

export function bucketOf(ms: number): number {
  const i = LATENCY_BOUNDS_MS.findIndex((bound) => ms <= bound);
  return i === -1 ? LATENCY_BOUNDS_MS.length : i;
}

export type RouteCell = { count: number; errors: number; hist: number[] };
/** One minute's samples by route key (`GET /offers/[id]`). */
export type MinuteStats = Record<string, RouteCell>;

const emptyCell = (): RouteCell => ({
  count: 0,
  errors: 0,
  hist: new Array<number>(HIST_SIZE).fill(0),
});

/** A 5xx is our error; a 4xx is the caller's (bad input, not found, rate limit) and isn't counted. */
export const isServerError = (status: number): boolean => status >= 500;

export function addSample(m: MinuteStats, route: string, status: number, durationMs: number): void {
  const cell = (m[route] ??= emptyCell());
  cell.count += 1;
  if (isServerError(status)) cell.errors += 1;
  const b = bucketOf(durationMs);
  cell.hist[b] = (cell.hist[b] ?? 0) + 1;
}

/** Nearest-rank p95 as the upper bound of its bucket; Infinity when it lies past the last bound. */
export function p95FromHist(hist: readonly number[]): number | null {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const rank = Math.ceil(0.95 * total);
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i] ?? 0;
    if (seen >= rank) return LATENCY_BOUNDS_MS[i] ?? Number.POSITIVE_INFINITY;
  }
  return Number.POSITIVE_INFINITY;
}

export type RouteSummary = {
  route: string;
  requests: number;
  perMinute: number;
  p95Ms: number | null;
  errorPct: number;
};

/** Merges minute buckets over a window of `windowMin` minutes; busiest route first. */
export function summarise(minutes: readonly MinuteStats[], windowMin: number): RouteSummary[] {
  const total: MinuteStats = {};
  for (const m of minutes) {
    for (const [route, cell] of Object.entries(m)) {
      const t = (total[route] ??= emptyCell());
      t.count += cell.count;
      t.errors += cell.errors;
      cell.hist.forEach((v, i) => {
        t.hist[i] = (t.hist[i] ?? 0) + v;
      });
    }
  }
  return Object.entries(total)
    .filter(([, c]) => c.count > 0)
    .map(([route, c]) => ({
      route,
      requests: c.count,
      perMinute: c.count / windowMin,
      p95Ms: p95FromHist(c.hist),
      errorPct: (c.errors / c.count) * 100,
    }))
    .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route));
}
