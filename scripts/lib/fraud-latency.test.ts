import { describe, expect, it } from "vitest";
import {
  assertLatencyRunAllowed,
  FRAUD_LATENCY_P95_MS,
  latencyVerdict,
  parseLatencyArgs,
  percentile,
} from "./fraud-latency";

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
    expect(parseLatencyArgs([])).toEqual({ awards: 20, timeoutMs: 180_000 });
    expect(parseLatencyArgs(["--awards", "5", "--timeout", "60"])).toEqual({
      awards: 5,
      timeoutMs: 60_000,
    });
    expect(() => parseLatencyArgs(["--awards", "0"])).toThrow();
    expect(() => parseLatencyArgs(["--awards", "51"])).toThrow();
    expect(() => parseLatencyArgs(["--timeout", "5"])).toThrow();
    expect(() => parseLatencyArgs(["--shop", "x"])).toThrow();
  });
});
