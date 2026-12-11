import { describe, expect, it } from "vitest";
import {
  assertLatencyRunAllowed,
  assertMakeAwardsAllowed,
  FRAUD_LATENCY_P95_MS,
  latencyVerdict,
  parseLatencyArgs,
  percentile,
  PROBE_PER_CUSTOMER,
  probePlan,
} from "./fraud-latency";

const DEMO = "0199d3e0-0000-7000-8000-000000000011";

describe("[P4-08] scripts/fraud-latency.ts (S9: test-only tooling)", () => {
  it("[P4-08] refuses to run in production (and anywhere but local, test and staging)", () => {
    expect(() => {
      assertLatencyRunAllowed("production");
    }).toThrow(/production/);
    expect(() => {
      assertLatencyRunAllowed("preview");
    }).toThrow();
    expect(() => {
      assertLatencyRunAllowed("");
    }).toThrow();
    for (const ok of ["local", "test", "staging"]) {
      expect(() => {
        assertLatencyRunAllowed(ok);
      }).not.toThrow();
    }
  });

  it("[P4-08] percentile: nearest rank over the sorted values", () => {
    const values = Array.from({ length: 20 }, (_, i) => (i + 1) * 1_000);
    expect(percentile(values, 95)).toBe(19_000);
    expect(percentile(values, 50)).toBe(10_000);
    expect(percentile([5], 95)).toBe(5);
    expect(() => percentile([], 95)).toThrow();
  });

  it("[P4-08] verdict: p95 under 60 s passes; a missing flag fails", () => {
    expect(FRAUD_LATENCY_P95_MS).toBe(60_000);
    expect(latencyVerdict([1_000, 2_000, 59_999], 0)).toMatchObject({ pass: true, p95: 59_999 });
    expect(latencyVerdict([1_000, 60_000], 0)).toMatchObject({ pass: false });
    expect(latencyVerdict([1_000, 2_000], 1)).toMatchObject({ pass: false, missing: 1 });
  });

  it("[P4-08] arguments: --awards 1–50 (default 20), --timeout seconds 10–600 (default 180)", () => {
    expect(parseLatencyArgs([])).toEqual({ awards: 20, timeoutMs: 180_000, makeAwards: 0 });
    expect(parseLatencyArgs(["--awards", "5", "--timeout", "60"])).toEqual({
      awards: 5,
      timeoutMs: 60_000,
      makeAwards: 0,
    });
    expect(() => parseLatencyArgs(["--awards", "0"])).toThrow();
    expect(() => parseLatencyArgs(["--awards", "51"])).toThrow();
    expect(() => parseLatencyArgs(["--timeout", "5"])).toThrow();
    expect(() => parseLatencyArgs(["--shop", "x"])).toThrow();
  });

  it("[P4-08] --make-awards: off by default, 1–30, measures the awards it makes, never with --awards", () => {
    expect(parseLatencyArgs(["--make-awards", "20"])).toEqual({
      awards: 20,
      timeoutMs: 180_000,
      makeAwards: 20,
    });
    for (const bad of ["0", "31", "2.5", "x", ""])
      expect(() => parseLatencyArgs(["--make-awards", bad])).toThrow(/make-awards/);
    expect(() => parseLatencyArgs(["--make-awards", "5", "--awards", "5"])).toThrow(/--awards/);
  });

  it("[P4-08] --make-awards refuses production by name, every env but staging and test, and any shop but the demo shop", () => {
    expect(() => {
      assertMakeAwardsAllowed("production", DEMO, DEMO);
    }).toThrow(/never runs in production/);
    // Narrower than the read-only run: local reads only.
    for (const env of ["local", "preview", ""])
      expect(() => {
        assertMakeAwardsAllowed(env, DEMO, DEMO);
      }).toThrow(/staging and test only/);
    expect(() => {
      assertMakeAwardsAllowed("staging", "0199d3e0-0000-7000-8000-000000000012", DEMO);
    }).toThrow(/demo shop only/);
    expect(() => {
      assertMakeAwardsAllowed("staging", "", "");
    }).toThrow(/demo shop only/);
    for (const env of ["staging", "test"])
      expect(() => {
        assertMakeAwardsAllowed(env, DEMO, DEMO);
      }).not.toThrow();
  });

  it("[P4-08] probe plan: round robin, at most 5 a customer (the daily request cap), refused past that", () => {
    expect(PROBE_PER_CUSTOMER).toBe(5);
    expect(probePlan(4, ["a", "b", "c"])).toEqual(["a", "b", "c", "a"]);
    const plan = probePlan(30, ["a", "b", "c", "d", "e", "f"]);
    for (const id of ["a", "b", "c", "d", "e", "f"])
      expect(plan.filter((x) => x === id)).toHaveLength(5);
    expect(() => probePlan(31, ["a", "b", "c", "d", "e", "f"])).toThrow(/needs more/);
    expect(() => probePlan(1, [])).toThrow();
  });
});
