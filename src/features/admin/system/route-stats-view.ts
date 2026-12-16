import type { RouteSummary } from "@/lib/route-stats";
import { agoText } from "./view-model";

/** P5-12 (C-305): the System page's "Requests, last hour" card, from the worker's per-route minute buckets. */
export const ROUTE_ROWS_SHOWN = 25;
/** The worker reads the access log every minute; older than this and the figures are going stale. */
const STALE_SEC = 3 * 60;
/** Highlight thresholds (a hint for the eye, not alerts). */
const SLOW_P95_MS = 1_000;
const FAILING_PCT = 1;

export type RouteStatsRow = {
  route: string;
  perMinute: string;
  requests: string;
  p95: string;
  errors: string;
  slow: boolean;
  failing: boolean;
};

export type RouteStatsCard = {
  state: "ok" | "stale" | "never" | "unavailable";
  readAgo: string;
  rows: RouteStatsRow[];
  more: number;
};

const trim = (n: number, digits: number): string => String(Number(n.toFixed(digits)));

function rateText(perMinute: number): string {
  if (perMinute >= 10) return trim(perMinute, 0);
  if (perMinute >= 1) return trim(perMinute, 1);
  return trim(perMinute, 2);
}

function p95Text(ms: number | null): string {
  if (ms === null) return "–";
  if (!Number.isFinite(ms)) return "> 30 s";
  return ms >= 1_000 ? `≤ ${trim(ms / 1_000, 1)} s` : `≤ ${String(ms)} ms`;
}

const pctText = (pct: number): string => (pct === 0 ? "0%" : `${trim(pct, 1)}%`);

export function routeStatsView(
  data: { rows: readonly RouteSummary[]; lastReadAt: Date | null } | null,
  now: Date,
): RouteStatsCard {
  if (!data) return { state: "unavailable", readAgo: "never", rows: [], more: 0 };
  const ageSec =
    data.lastReadAt === null
      ? null
      : Math.max(0, Math.floor((now.getTime() - data.lastReadAt.getTime()) / 1000));
  const state = ageSec === null ? "never" : ageSec > STALE_SEC ? "stale" : "ok";
  return {
    state,
    readAgo: agoText(ageSec),
    rows: data.rows.slice(0, ROUTE_ROWS_SHOWN).map((r) => ({
      route: r.route,
      perMinute: rateText(r.perMinute),
      requests: String(r.requests),
      p95: p95Text(r.p95Ms),
      errors: pctText(r.errorPct),
      slow: r.p95Ms !== null && r.p95Ms >= SLOW_P95_MS,
      failing: r.errorPct >= FAILING_PCT,
    })),
    more: Math.max(0, data.rows.length - ROUTE_ROWS_SHOWN),
  };
}
