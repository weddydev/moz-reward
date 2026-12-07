/**
 * Holds the launch tier's 1,000 concurrent SSE connections and measures delivery (P2-16 step I; logic and tests in
 * scripts/lib/load-sse.ts). Started beside k6 by `pnpm test:load:launch`; on its own:
 *   LOAD_TOKENS_FILE=<file> BASE_URL=<url> pnpm tsx tests/load/sse-hold.ts
 * Env: BASE_URL, LOAD_TOKENS_FILE (read here, never printed), SSE_CONNECTIONS (1000), DURATION (15m), RAMP (2m),
 * PROBES (2; the same value k6's launch.js keeps out of its traffic), PROBE_EVERY (5s), STAGING_BASIC_AUTH_USER/
 * _PASSWORD, SUMMARY_FILE (JSON summary). Prints counts and timings only. Exit 0 = verdict pass.
 */
import dns from "node:dns";
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { isDirectRun } from "@/lib/is-direct-run";
import {
  type LoadTokenFile,
  holdSummaryLines,
  holdVerdict,
  parseHoldConfig,
  runHold,
} from "../../scripts/lib/load-sse";
import { sourceIpProblem } from "./lib/load-report.js";

// P2-16 step N: the load-test exemption is one IPv4, so every stream leaves over IPv4 (first address of the IPv4-
// first lookup, no Happy Eyeballs fallback). `undici`'s Agent isn't a dependency; the trace check below proves it.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

async function main(): Promise<number> {
  const cfg = parseHoldConfig(process.env);
  const file = process.env.LOAD_TOKENS_FILE;
  if (!file) {
    console.error("sse-hold: needs LOAD_TOKENS_FILE");
    return 2;
  }
  const tokens = JSON.parse(readFileSync(file, "utf8")) as LoadTokenFile;
  const expectedIp = process.env.LOAD_TEST_IP;
  if (expectedIp) {
    // Cloudflare's own answer, before any stream opens: the same address it sends the app as CF-Connecting-IP.
    const res = await fetch(`${cfg.baseUrl}/cdn-cgi/trace`).catch(() => null);
    const problem = sourceIpProblem(expectedIp, res?.ok ? await res.text() : "");
    if (problem) {
      console.error(`sse-hold: ${problem}`);
      return 2;
    }
    console.warn("sse-hold: source IP matches LOAD_TEST_IP");
  }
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
