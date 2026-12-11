import { parseArgs } from "node:util";

/**
 * `pnpm fraud:latency` helpers (P4-08 acceptance "flag raised p95 < 60 s after the triggering award on staging"; plan
 * §5 "Test-only tooling", design check S9). Pure, so they are unit-tested without a database.
 */

/** The bound the staging run must meet. */
export const FRAUD_LATENCY_P95_MS = 60_000;

/** Test tooling: local, test and staging only (an allowlist, as the demo seed), never production. */
export function assertLatencyRunAllowed(appEnv: string): void {
  if (!["local", "test", "staging"].includes(appEnv))
    throw new Error(
      `fraud:latency runs in local, test and staging only, never production (APP_ENV=${appEnv || "unset"})`,
    );
}

/**
 * `--make-awards N` (DECISIONS 2026-12-11 "P4-08 step I — fraud:latency makes its own staging awards"): the one write
 * this tool may do, so it is narrower than the read-only run. Staging and test only (local runs read only), production
 * named and refused first, and only at the demo shop (`demoShopId`, the caller's fixed Brew & Bloom id).
 */
export function assertMakeAwardsAllowed(appEnv: string, shopId: string, demoShopId: string): void {
  if (appEnv === "production")
    throw new Error("fraud:latency --make-awards never runs in production (APP_ENV=production)");
  if (!["staging", "test"].includes(appEnv))
    throw new Error(
      `fraud:latency --make-awards runs in staging and test only (APP_ENV=${appEnv || "unset"})`,
    );
  if (!demoShopId || shopId !== demoShopId)
    throw new Error("fraud:latency --make-awards awards at the demo shop only");
}

/** The receipt line every award `--make-awards` makes carries, so staging's receipts show what they are. */
export const LATENCY_PROBE_ITEM = "fraud:latency probe";

/** A customer's points requests per UK day (`DAILY_REQUEST_CAP`); the probe never asks one customer for more. */
export const PROBE_PER_CUSTOMER = 5;

/**
 * Which customer each probe award goes to: round robin over `customerIds`, at most `PROBE_PER_CUSTOMER` each, so 30
 * awards over the six demo members stay at 5 each (inside rule 3's weekly bound). Throws when they can't hold `n`.
 */
export function probePlan(n: number, customerIds: readonly string[]): string[] {
  if (n > customerIds.length * PROBE_PER_CUSTOMER)
    throw new RangeError(
      `--make-awards ${String(n)} needs more than ${String(customerIds.length)} customer(s) can take today`,
    );
  return Array.from({ length: n }, (_, i) => customerIds[i % customerIds.length] as string);
}

/** Nearest-rank percentile of `values` (ms). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new RangeError("percentile of no values");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

export type LatencyVerdict = {
  pass: boolean;
  p50: number;
  p95: number;
  max: number;
  missing: number;
};

/** Pass = every award flagged and p95 under the bound. */
export function latencyVerdict(latencies: readonly number[], missing: number): LatencyVerdict {
  const p95 = latencies.length > 0 ? percentile(latencies, 95) : Number.POSITIVE_INFINITY;
  return {
    pass: missing === 0 && p95 < FRAUD_LATENCY_P95_MS,
    p50: latencies.length > 0 ? percentile(latencies, 50) : Number.POSITIVE_INFINITY,
    p95,
    max: latencies.length > 0 ? Math.max(...latencies) : Number.POSITIVE_INFINITY,
    missing,
  };
}

export type LatencyArgs = { awards: number; timeoutMs: number; makeAwards: number };

/**
 * `--awards N` (1–50, default 20), `--timeout S` (10–600 s, default 180) and `--make-awards N` (1–30, default off:
 * read only; it then measures exactly the awards it made, so `--awards` can't be given with it). Anything else is
 * refused.
 */
export function parseLatencyArgs(argv: readonly string[]): LatencyArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      awards: { type: "string" },
      timeout: { type: "string" },
      "make-awards": { type: "string" },
    },
    strict: true,
  });
  const awards = values.awards === undefined ? 20 : Number(values.awards);
  const timeout = values.timeout === undefined ? 180 : Number(values.timeout);
  const make = values["make-awards"] === undefined ? 0 : Number(values["make-awards"]);
  if (!Number.isInteger(awards) || awards < 1 || awards > 50)
    throw new RangeError("--awards must be a whole number from 1 to 50");
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600)
    throw new RangeError("--timeout must be a whole number of seconds from 10 to 600");
  if (values["make-awards"] !== undefined) {
    if (!Number.isInteger(make) || make < 1 || make > 30)
      throw new RangeError("--make-awards must be a whole number from 1 to 30");
    if (values.awards !== undefined)
      throw new RangeError("--make-awards measures the awards it makes: leave out --awards");
  }
  return { awards: make > 0 ? make : awards, timeoutMs: timeout * 1000, makeAwards: make };
}
