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

/** `--awards N` (1–50, default 20) and `--timeout S` (10–600 s, default 180); anything else is refused. */
export function parseLatencyArgs(argv: readonly string[]): { awards: number; timeoutMs: number } {
  const { values } = parseArgs({
    args: [...argv],
    options: { awards: { type: "string" }, timeout: { type: "string" } },
    strict: true,
  });
  const awards = values.awards === undefined ? 20 : Number(values.awards);
  const timeout = values.timeout === undefined ? 180 : Number(values.timeout);
  if (!Number.isInteger(awards) || awards < 1 || awards > 50)
    throw new RangeError("--awards must be a whole number from 1 to 50");
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600)
    throw new RangeError("--timeout must be a whole number of seconds from 10 to 600");
  return { awards, timeoutMs: timeout * 1000 };
}
