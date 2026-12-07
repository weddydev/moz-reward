import { describe, expect, it } from "vitest";
import { loadId } from "@/server/db/load-seed";
import {
  ProbePool,
  ProbeTracker,
  ReconnectLog,
  holdSummaryLines,
  holdVerdict,
  parseHoldConfig,
  percentile,
  planStreams,
} from "./load-sse";

const SCAN_SHOP = loadId("shop", 0);
const customers = (n: number) =>
  Array.from({ length: n }, (_, g) => ({
    userId: loadId("customer", g),
    cookie: `c=${String(g)}`,
  }));
const staff = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    shopId: SCAN_SHOP,
    role: i === 0 ? ("owner" as const) : ("staff" as const),
    cookie: `s=${String(i)}`,
  }));

describe("[P2-16] sse-hold config", () => {
  it("[P2-16] has the launch-tier defaults and reads overrides", () => {
    expect(parseHoldConfig({})).toEqual({
      baseUrl: "http://localhost:3000",
      connections: 1_000,
      durationMs: 15 * 60_000,
      rampMs: 120_000,
      probes: 40,
      probeEveryMs: 5_000,
      probeTimeoutMs: 30_000,
      deliveryP95Ms: 3_000,
    });
    expect(
      parseHoldConfig({
        BASE_URL: "https://x.test/",
        SSE_CONNECTIONS: "20",
        DURATION: "45s",
        RAMP: "5s",
      }),
    ).toMatchObject({
      baseUrl: "https://x.test",
      connections: 20,
      durationMs: 45_000,
      rampMs: 5_000,
    });
    expect(parseHoldConfig({ DURATION: "2m" }).durationMs).toBe(120_000);
  });

  it("[P2-16] refuses a bad number instead of guessing", () => {
    expect(() => parseHoldConfig({ SSE_CONNECTIONS: "lots" })).toThrow(/SSE_CONNECTIONS/);
    expect(() => parseHoldConfig({ DURATION: "15 minutes" })).toThrow(/DURATION/);
    expect(() => parseHoldConfig({ SSE_CONNECTIONS: "0" })).toThrow(/SSE_CONNECTIONS/);
  });
});

describe("[P2-16] sse-hold stream plan", () => {
  it("[P2-16] one shop stream per staff member, then one own stream per customer, probes first; no user twice", () => {
    const plan = planStreams(
      { cookieName: "moz", staff: staff(20), customers: customers(5_000) },
      1_000,
      2,
    );
    expect(plan.streams).toHaveLength(1_000);
    expect(plan.short).toBe(0);
    expect(plan.streams.filter((s) => s.path === `/api/sse/shop/${SCAN_SHOP}`)).toHaveLength(20);
    const me = plan.streams.filter((s) => s.path === "/api/sse/me");
    expect(me).toHaveLength(980);
    expect(new Set(me.map((s) => s.cookie)).size).toBe(980);
    // Probe customers are scan-shop members (g ≡ 0 mod 200) and hold their own stream.
    expect(plan.probes.map((p) => p.userId)).toEqual([
      loadId("customer", 0),
      loadId("customer", 200),
    ]);
    for (const p of plan.probes) expect(me.some((s) => s.cookie === p.cookie)).toBe(true);
    expect(plan.approver?.role).toBe("owner");
    // Requests send the whole header: the file's cookie name with each session's value.
    expect(plan.approver?.cookie).toBe("moz=s=0");
    expect(me[0]?.cookie).toBe("moz=c=0");
  });

  it("[P2-16] says how many streams it is short when there aren't enough distinct users (never doubles up)", () => {
    const plan = planStreams(
      { cookieName: "moz", staff: staff(2), customers: customers(10) },
      1_000,
      2,
    );
    expect(plan.streams).toHaveLength(12);
    expect(plan.short).toBe(988);
  });

  it("[P2-16] keeps the shop streams under the per-shop cap (50)", () => {
    const plan = planStreams(
      { cookieName: "moz", staff: staff(80), customers: customers(10) },
      100,
      0,
    );
    expect(plan.streams.filter((s) => s.path.startsWith("/api/sse/shop/"))).toHaveLength(50);
  });
});

describe("[P2-16] sse-hold accounting", () => {
  it("[P2-16] probes take turns, each customer at most 5 times a day; then the pool is used up", () => {
    const pool = new ProbePool(["a", "b"], 2);
    expect([pool.next(), pool.next(), pool.next(), pool.next(), pool.next()]).toEqual([
      "a",
      "b",
      "a",
      "b",
      null,
    ]);
    expect(new ProbePool([], 5).next()).toBeNull();
  });

  it("[P2-16] percentile is nearest-rank, null when empty", () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([10, 1, 9, 2, 8, 3, 7, 4, 6, 5], 50)).toBe(5);
  });

  it("[P2-16] counts every reconnect by its cause (none hidden)", () => {
    const log = new ReconnectLog();
    log.attempt("a");
    log.attempt("a");
    log.ended("a", "closed:refresh");
    log.attempt("a");
    log.ended("a", "dropped");
    log.attempt("a");
    log.attempt("b");
    log.ended("b", "http-429");
    log.attempt("b");
    expect(log.summary()).toEqual({
      attempts: 6,
      reconnects: 4,
      causes: { "closed:refresh": 1, dropped: 1, "http-429": 1, unknown: 1 },
    });
  });

  it("[P2-16] a probe's delivery is timed from the action's answer to its event; late ones are lost, not dropped", () => {
    const t = new ProbeTracker(30_000);
    t.expect("shop", "r1", 1_000);
    t.expect("shop", "r2", 1_000);
    t.expect("user", "r1", 2_000);
    expect(t.seen("shop", "r1", 1_400)).toBe(true);
    expect(t.seen("shop", "r1", 1_500)).toBe(false); // a duplicate counts once
    expect(t.seen("shop", "zz", 1_500)).toBe(false);
    t.sweep(32_001);
    expect(t.seen("user", "r1", 32_500)).toBe(false); // after its timeout it stays lost
    expect(t.summary()).toEqual({
      shop: { samples: [400], lost: 1 },
      user: { samples: [], lost: 1 },
    });
  });
});

describe("[P2-16] sse-hold verdict and lines", () => {
  const ok = {
    target: 1_000,
    opened: 1_000,
    short: 0,
    peakOpen: 1_000,
    openAtEnd: 998,
    reconnects: { attempts: 1_003, reconnects: 3, causes: { dropped: 3 } },
    delivery: { shop: { samples: [200, 300, 900], lost: 0 }, user: { samples: [250], lost: 0 } },
    probeErrors: {},
  };

  it("[P2-16] passes at target with delivery p95 < 3 s and no lost probe; reconnects are reported, not failed", () => {
    expect(holdVerdict(ok, 3_000)).toEqual({ pass: true, reasons: [] });
    const lines = holdSummaryLines(ok);
    expect(lines.join("\n")).toMatch(
      /sse-hold: streams target 1000 opened 1000 short 0 peak 1000 at-end 998/,
    );
    expect(lines.join("\n")).toMatch(/sse-hold: reconnects 3 \(dropped 3\)/);
    expect(lines.join("\n")).toMatch(
      /sse-hold: delivery shop n 3 p50 300ms p95 900ms max 900ms lost 0/,
    );
    expect(lines.at(-1)).toBe("sse-hold: verdict pass");
  });

  it("[P2-16] fails when short of the target, slow, lost or never measured", () => {
    expect(holdVerdict({ ...ok, short: 12, opened: 988 }, 3_000).reasons).toEqual([
      "12 streams short of 1000",
    ]);
    expect(
      holdVerdict(
        { ...ok, delivery: { ...ok.delivery, user: { samples: [3_500], lost: 1 } } },
        3_000,
      ).reasons,
    ).toEqual(["user delivery p95 3500 ms ≥ 3000 ms", "user: 1 probe event(s) lost"]);
    expect(
      holdVerdict(
        { ...ok, delivery: { shop: { samples: [], lost: 0 }, user: { samples: [], lost: 0 } } },
        3_000,
      ).reasons,
    ).toEqual(["shop delivery never measured", "user delivery never measured"]);
    const failing = { ...ok, probeErrors: { "approve:LIMIT_REACHED": 3, "request:CONFLICT": 1 } };
    expect(holdSummaryLines(failing)).toContain(
      "sse-hold: probe errors approve:LIMIT_REACHED 3, request:CONFLICT 1",
    );
    expect(holdVerdict(failing, 3_000).reasons).toEqual([
      "4 probe action(s) failed (approve:LIMIT_REACHED 3, request:CONFLICT 1)",
    ]);
  });
});
