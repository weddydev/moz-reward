import { describe, expect, it } from "vitest";
import {
  CORRECTNESS,
  PROFILES,
  classLine,
  durationSec,
  failureClass,
  failureLine,
  profileFor,
  profileScenarios,
  showsLoadShop,
  targetLines,
} from "../../tests/load/lib/profiles.js";

describe("[P5-11] load profiles", () => {
  it("[P5-11] are the brief's: 60/s 30 min, 30/s 1 h, 150/s 2 min, 1,000 streams, 10 scans/s, 10,000 members", () => {
    const full = (name: string) => {
      const { mix, scan, sse, fanout, duration, reduced } = profileFor(name, {});
      return { mix, scan, sse, fanout, duration, reduced };
    };
    const none = { mix: 0, scan: 0, sse: 0, fanout: 0, reduced: false };
    expect(full("peak2x")).toEqual({ ...none, mix: 60, duration: "30m" });
    expect(full("soak")).toEqual({ ...none, mix: 30, duration: "1h" });
    expect(full("spike")).toEqual({ ...none, mix: 150, duration: "2m" });
    expect(full("sse")).toMatchObject({ sse: 1_000 });
    expect(full("scans")).toMatchObject({ scan: 10, mix: 0 });
    expect(full("fanout")).toMatchObject({ fanout: 10_000, mix: 0, scan: 0 });
    expect(full("deploy-window")).toMatchObject({ mix: 5, duration: "30m" });
    expect(Object.keys(PROFILES)).toHaveLength(7);
  });

  it("[P5-11] every rate and length can be overridden, and a smaller run says so", () => {
    const p = profileFor("peak2x", { RATE: "4", DURATION: "20s", SCAN_RATE: "3" });
    // SCAN_RATE can't switch on a part the profile doesn't have.
    expect(p).toMatchObject({ mix: 4, scan: 0, durationSec: 20, reduced: true });
    expect(profileFor("sse", { SSE_CONNECTIONS: "20" })).toMatchObject({ sse: 20, reduced: true });
    expect(profileFor("soak", { DURATION: "60m" }).reduced).toBe(false);
  });

  it("[P5-11] refuses an unknown profile, a rate that isn't a number and a length over 2 h", () => {
    expect(() => profileFor("nope", {})).toThrow(/unknown profile/);
    expect(() => profileFor("constructor", {})).toThrow(/unknown profile/);
    expect(() => profileFor("spike", { RATE: "1e3" })).toThrow(/RATE/);
    expect(() => profileFor("spike", { RATE: "2000" })).toThrow(/RATE/);
    for (const bad of ["3h", "0s", "10", "", "-5m"]) expect(() => durationSec(bad)).toThrow();
  });

  it("[P5-11] leaves a scenario with rate 0 out (k6 refuses it)", () => {
    expect(Object.keys(profileScenarios(profileFor("scans", {})))).toEqual(["scans"]);
    expect(Object.keys(profileScenarios(profileFor("soak", {})))).toEqual(["mix"]);
    expect(profileScenarios(profileFor("fanout", {}))).toEqual({});
    expect(profileScenarios(profileFor("spike", {})).mix).toMatchObject({
      rate: 150,
      duration: "2m",
      exec: "mix",
    });
  });

  it("[P5-11] tells an error in our code from overload and from the run's own limits", () => {
    expect(failureClass({ status: 200, code: "INTERNAL" })).toBe("internal");
    expect(failureClass({ status: 500 })).toBe("internal");
    expect(failureClass({ status: 200, wrongData: true })).toBe("wrong-data");
    for (const status of [0, 502, 503, 504]) expect(failureClass({ status })).toBe("overload");
    expect(failureClass({ status: 200, code: "UNAVAILABLE" })).toBe("overload");
    expect(failureClass({ status: 429 })).toBe("limited");
    expect(failureClass({ status: 200, code: "UNAUTHENTICATED" })).toBe("broken-flow");
    expect(failureClass({ status: 200, code: null })).toBe("broken-flow");
    expect(failureClass({ status: 307 })).toBe("broken-flow");
    expect(CORRECTNESS).toEqual(["internal", "wrong-data", "broken-flow"]);
  });

  it("[P5-11] a page must show its own shop's name, not one that starts the same", () => {
    expect(showsLoadShop("<h1>Load Shop 1</h1>", 1)).toBe(true);
    expect(showsLoadShop("<h1>Load Shop 10</h1>", 1)).toBe(false);
    expect(showsLoadShop("Load Shop 12, Load Shop 1", 1)).toBe(true);
    expect(showsLoadShop("Something went wrong", 1)).toBe(false);
  });

  it("[P5-11] records each number beside its target, a miss included, without a verdict", () => {
    const lines = targetLines({
      "http_req_duration{kind:action}": { values: { "p(95)": 412.4, "p(99)": 700 } },
      http_req_failed: { values: { rate: 0.0012 } },
    });
    expect(lines).toEqual([
      "k6-target: actions p95 412ms (target < 300ms) missed, recorded",
      "k6-target: actions p99 700ms (target < 800ms) met",
      "k6-target: pages p95 not measured (target < 800ms)",
      "k6-target: failed requests 0.12% (target < 0.50%) met",
      "k6-target: dropped iterations 0 (target < 1) met",
    ]);
  });

  it("[P5-11] a kind of request the profile never sent is not measured, never a met target", () => {
    // k6 2.4.0's summary of a `scans` run: a submetric a threshold names is there with zeros.
    const none = { avg: 0, med: 0, "p(95)": 0, "p(99)": 0, max: 0, count: 0 };
    const lines = targetLines({ "http_req_duration{kind:page}": { values: none } });
    expect(lines).toContain("k6-target: pages p95 not measured (target < 800ms)");
  });

  it("[P5-11] prints counts and a failure's kind only", () => {
    expect(classLine({ internal: 2, overload: 5 })).toBe(
      "k6-failures: internal 2 wrong-data 0 broken-flow 0 overload 5 limited 0",
    );
    expect(
      failureLine({ class: "internal", flow: "approve", status: 200, code: "INTERNAL", at: 0 }),
    ).toBe(
      "k6-failure class=internal flow=approve status=200 code=INTERNAL at=1970-01-01T00:00:00.000Z",
    );
    expect(
      failureLine({ class: "broken-flow", flow: "wallet", status: 200, code: "<b>", at: 0 }),
    ).toContain("code=none");
  });
});
