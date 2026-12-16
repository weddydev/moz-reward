import { describe, expect, it } from "vitest";
import { ROUTE_ROWS_SHOWN, routeStatsView } from "./route-stats-view";

const NOW = new Date("2026-12-16T10:30:00Z");
const row = (
  route: string,
  requests: number,
  over: Partial<{ p95Ms: number | null; errorPct: number }> = {},
) => ({
  route,
  requests,
  perMinute: requests / 60,
  p95Ms: 50,
  errorPct: 0,
  ...over,
});

describe("[P5-12] System page: requests per route, last hour (C-305)", () => {
  it("formats rate per minute, p95 and error rate; flags 5xx ≥ 1% and p95 ≥ 1 s", () => {
    const view = routeStatsView(
      {
        rows: [
          row("GET /offers", 600, { p95Ms: 100 }),
          row("POST /api/me/scan", 30, { p95Ms: 1_000, errorPct: (1 / 30) * 100 }),
          row("GET /s/[code]", 3, { p95Ms: Number.POSITIVE_INFINITY }),
        ],
        lastReadAt: new Date(NOW.getTime() - 40_000),
      },
      NOW,
    );
    expect(view.state).toBe("ok");
    expect(view.readAgo).toBe("40 s ago");
    expect(view.rows[0]).toEqual({
      route: "GET /offers",
      perMinute: "10",
      requests: "600",
      p95: "≤ 100 ms",
      errors: "0%",
      slow: false,
      failing: false,
    });
    expect(view.rows[1]).toMatchObject({ p95: "≤ 1 s", errors: "3.3%", slow: true, failing: true });
    expect(view.rows[2]).toMatchObject({ perMinute: "0.05", p95: "> 30 s", slow: true });
  });

  it("shows the busiest routes and says how many more there are", () => {
    const rows = Array.from({ length: ROUTE_ROWS_SHOWN + 3 }, (_, i) =>
      row(`GET /r${String(i)}`, 100 - i),
    );
    const view = routeStatsView({ rows, lastReadAt: NOW }, NOW);
    expect(view.rows).toHaveLength(ROUTE_ROWS_SHOWN);
    expect(view.more).toBe(3);
  });

  it("no reader yet, a stale reader and Redis down each say so plainly", () => {
    expect(routeStatsView({ rows: [], lastReadAt: null }, NOW)).toMatchObject({
      state: "never",
      rows: [],
    });
    expect(
      routeStatsView({ rows: [], lastReadAt: new Date(NOW.getTime() - 5 * 60_000) }, NOW),
    ).toMatchObject({
      state: "stale",
      readAgo: "5 min ago",
    });
    expect(routeStatsView(null, NOW)).toMatchObject({ state: "unavailable", rows: [] });
  });

  it("a fresh reader with no requests in the hour is ok and empty", () => {
    expect(routeStatsView({ rows: [], lastReadAt: NOW }, NOW)).toMatchObject({
      state: "ok",
      rows: [],
    });
  });
});
