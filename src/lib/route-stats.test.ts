import { describe, expect, it } from "vitest";
import { ROUTE_PATTERNS } from "./route-patterns.generated";
import {
  LATENCY_BOUNDS_MS,
  type MinuteStats,
  addSample,
  bucketOf,
  compileRoutes,
  p95FromHist,
  parseAccessLine,
  routeKey,
  summarise,
} from "./route-stats";
import { collectRoutePatterns } from "../../scripts/lib/route-patterns";

const line = (over: Record<string, unknown> = {}, req: Record<string, unknown> = {}): string =>
  JSON.stringify({
    level: "info",
    ts: 1_794_761_082.712,
    logger: "http.log.access.log0",
    msg: "handled request",
    request: {
      proto: "HTTP/2.0",
      method: "GET",
      host: "staging.example.com",
      uri: "/offers",
      ...req,
    },
    bytes_read: 0,
    duration: 0.0123,
    size: 15,
    status: 200,
    ...over,
  });

describe("[P5-12] route patterns come from src/app (C-305)", () => {
  it("the generated list matches the app folder (run `tsx scripts/route-patterns.ts` after adding a route)", () => {
    expect([...ROUTE_PATTERNS]).toEqual(collectRoutePatterns("src/app"));
  });

  it("drops route groups and keeps dynamic segments in Next's own syntax", () => {
    expect(ROUTE_PATTERNS).toContain("/");
    expect(ROUTE_PATTERNS).toContain("/admin/system");
    expect(ROUTE_PATTERNS).toContain("/robots.txt");
    expect(ROUTE_PATTERNS.some((p) => p.includes("("))).toBe(false);
    expect(ROUTE_PATTERNS.some((p) => /\[[a-zA-Z]+\]/.test(p))).toBe(true);
  });
});

describe("[P5-12] a request path maps to a route pattern, never to the raw path (C-305)", () => {
  const routeOf = compileRoutes([
    "/",
    "/offers",
    "/offers/[id]",
    "/offers/new",
    "/s/[code]",
    "/api/auth/[...all]",
    "/docs/[[...slug]]",
  ]);

  it("a static segment wins over a dynamic one at the same place", () => {
    expect(routeOf("/offers/new")).toBe("/offers/new");
    expect(routeOf("/offers/abc-123")).toBe("/offers/[id]");
  });

  it("a shop code or an id never reaches the stats (only the pattern does)", () => {
    expect(routeOf("/s/ZX81QK")).toBe("/s/[code]");
  });

  it("catch-all takes one or more segments, optional catch-all also none", () => {
    expect(routeOf("/api/auth/sign-in/email")).toBe("/api/auth/[...all]");
    expect(routeOf("/api/auth")).toBe("(other)");
    expect(routeOf("/docs")).toBe("/docs/[[...slug]]");
    expect(routeOf("/docs/a/b")).toBe("/docs/[[...slug]]");
  });

  it("a trailing slash and a query string make no difference", () => {
    expect(routeOf("/offers/")).toBe("/offers");
    expect(routeOf("/offers?near=1")).toBe("/offers");
    expect(routeOf("/")).toBe("/");
  });

  it("Next's own assets and public files get fixed buckets; anything unknown is (other)", () => {
    expect(routeOf("/_next/static/chunks/app-1a2b.js")).toBe("/_next/static");
    expect(routeOf("/_next/image")).toBe("/_next/image");
    expect(routeOf("/_next/webpack-hmr")).toBe("/_next");
    expect(routeOf("/icons/icon-192.png")).toBe("(static)");
    expect(routeOf("/sw.js")).toBe("(static)");
    expect(routeOf("/wp-login.php")).toBe("(static)");
    expect(routeOf("/wp-admin/setup")).toBe("(other)");
  });

  it("a route key carries the method; unusual methods share one name", () => {
    expect(routeKey("POST", "/offers")).toBe("POST /offers");
    expect(routeKey("get", "/offers")).toBe("GET /offers");
    expect(routeKey("PROPFIND", "/offers")).toBe("OTHER /offers");
  });
});

describe("[P5-12] Caddy access-log lines (C-305)", () => {
  it("reads time, method, path, status and duration in ms", () => {
    expect(parseAccessLine(line(), "staging.example.com")).toEqual({
      tsMs: 1_794_761_082_712,
      method: "GET",
      path: "/offers",
      status: 200,
      durationMs: 12.3,
    });
  });

  it("skips another host (Umami shares production's Caddy) unless no host filter is given", () => {
    const umami = line({}, { host: "stats.example.com" });
    expect(parseAccessLine(umami, "staging.example.com")).toBeNull();
    expect(parseAccessLine(umami, null)).not.toBeNull();
  });

  it("skips garbage, other loggers and lines missing a field without throwing", () => {
    expect(parseAccessLine("not json", null)).toBeNull();
    expect(parseAccessLine("", null)).toBeNull();
    expect(parseAccessLine(line({ logger: "http.handlers.reverse_proxy" }), null)).toBeNull();
    expect(parseAccessLine(line({ status: "200" }), null)).toBeNull();
    expect(parseAccessLine(line({ duration: -1 }), null)).toBeNull();
    expect(parseAccessLine(line({}, { uri: "offers" }), null)).toBeNull();
  });
});

describe("[P5-12] latency histogram and p95 (C-305)", () => {
  it("puts a duration in the first bucket whose bound holds it; past the last bound is the overflow bucket", () => {
    expect(bucketOf(0)).toBe(0);
    expect(bucketOf(LATENCY_BOUNDS_MS[0])).toBe(0);
    expect(bucketOf(LATENCY_BOUNDS_MS[0] + 0.1)).toBe(1);
    expect(bucketOf(1e9)).toBe(LATENCY_BOUNDS_MS.length);
  });

  it("p95 is the bound of the bucket holding the nearest-rank 95th sample", () => {
    const hist = new Array<number>(LATENCY_BOUNDS_MS.length + 1).fill(0);
    hist[bucketOf(20)] = 95;
    hist[bucketOf(900)] = 5;
    expect(p95FromHist(hist)).toBe(LATENCY_BOUNDS_MS[bucketOf(20)]);
    hist[bucketOf(900)] = 6; // 101 samples: rank 96 falls in the slow bucket
    expect(p95FromHist(hist)).toBe(LATENCY_BOUNDS_MS[bucketOf(900)]);
  });

  it("no samples → no p95; everything in overflow → reported as above the last bound", () => {
    const hist = new Array<number>(LATENCY_BOUNDS_MS.length + 1).fill(0);
    expect(p95FromHist(hist)).toBeNull();
    hist[LATENCY_BOUNDS_MS.length] = 3;
    expect(p95FromHist(hist)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("[P5-12] the hour summary per route (C-305)", () => {
  it("adds requests, 5xx errors and latencies over the minutes, busiest route first", () => {
    const m1: MinuteStats = {};
    const m2: MinuteStats = {};
    for (let i = 0; i < 30; i++) addSample(m1, "GET /offers", 200, 40);
    addSample(m1, "GET /offers", 503, 40);
    addSample(m1, "GET /offers", 404, 40); // 4xx is the caller's mistake, not an error of ours
    addSample(m2, "POST /api/me/scan", 500, 2_000);
    addSample(m2, "POST /api/me/scan", 200, 30);
    for (let i = 0; i < 28; i++) addSample(m2, "GET /offers", 200, 40);

    const rows = summarise([m1, m2], 60);
    expect(rows.map((r) => r.route)).toEqual(["GET /offers", "POST /api/me/scan"]);
    expect(rows[0]).toMatchObject({ requests: 60, perMinute: 1, errorPct: (1 / 60) * 100 });
    expect(rows[1]).toMatchObject({ requests: 2, errorPct: 50 });
    expect(rows[1]?.p95Ms).toBe(LATENCY_BOUNDS_MS[bucketOf(2_000)]);
  });

  it("an empty hour gives no rows", () => {
    expect(summarise([], 60)).toEqual([]);
    expect(summarise([{}], 60)).toEqual([]);
  });
});
