/**
 * Holds the launch tier's 1,000 concurrent SSE connections and measures delivery (P2-16 step I; logic and tests in
 * scripts/lib/load-sse.ts). Started beside k6 by `pnpm test:load:launch`; on its own:
 *   LOAD_TOKENS_FILE=<file> BASE_URL=<url> pnpm tsx tests/load/sse-hold.ts
 * Env: BASE_URL, LOAD_TOKENS_FILE (read here, never printed), SSE_CONNECTIONS (1000), DURATION (15m), RAMP (2m),
 * PROBES (2; the same value k6's launch.js keeps out of its traffic), PROBE_EVERY (5s), STAGING_BASIC_AUTH_USER/
 * _PASSWORD, SUMMARY_FILE (JSON summary). Prints counts and timings only. Exit 0 = verdict pass.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { isDirectRun } from "@/lib/is-direct-run";
import {
  type LoadTokenFile,
  holdSummaryLines,
  holdVerdict,
  parseHoldConfig,
  runHold,
} from "../../scripts/lib/load-sse";

async function main(): Promise<number> {
  const cfg = parseHoldConfig(process.env);
  const file = process.env.LOAD_TOKENS_FILE;
  if (!file) {
    console.error("sse-hold: needs LOAD_TOKENS_FILE");
    return 2;
  }
  const tokens = JSON.parse(readFileSync(file, "utf8")) as LoadTokenFile;
  const user = process.env.STAGING_BASIC_AUTH_USER ?? "";
  const password = process.env.STAGING_BASIC_AUTH_PASSWORD ?? "";
  const summary = await runHold(cfg, tokens, {
    fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => {
      console.warn(line);
    },
    basicAuth:
      user && password ? `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` : "",
  });
  for (const line of holdSummaryLines(summary, cfg.deliveryP95Ms)) console.warn(line);
  if (process.env.SUMMARY_FILE)
    writeFileSync(process.env.SUMMARY_FILE, `${JSON.stringify(summary, null, 1)}\n`, {
      mode: 0o600,
    });
  return holdVerdict(summary, cfg.deliveryP95Ms).pass ? 0 : 1;
}

if (isDirectRun(import.meta.url)) {
  void main()
    .catch((err: unknown) => {
      console.error(`sse-hold: failed: ${err instanceof Error ? err.message : "unknown error"}`);
      return 1;
    })
    .then((code) => {
      process.exit(code);
    });
}
