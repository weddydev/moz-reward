import { describe, expect, it } from "vitest";
import { launchOutDir, launchVerdict, queueLagCommand, queueLagMode } from "./load-launch";

const K6_OK = [
  "k6-flows-skipped: none",
  "k6-flow: landing n 100 ok 100 refused 0 failed 0 p95 80ms p99 120ms",
  "k6-flow: claim n 40 ok 30 refused 10 failed 0 p95 80ms p99 120ms",
  "k6-totals: requests 27000 rate 30.0/s failed 0.00% dropped 0 max-vus 60",
  "k6-thresholds: all passed",
].join("\n");
const SSE_OK = [
  "sse-hold: 1000 streams started (short 0)",
  "sse-hold: streams target 1000 opened 1000 short 0 peak 1000 at-end 1000",
  "sse-hold: verdict pass",
].join("\n");
const base = {
  k6Code: 0,
  k6Out: K6_OK,
  sseCode: 0,
  sseOut: SSE_OK,
  lags: [2, 5, 3],
  maxLagSec: 60,
  clock: { wallMs: 900_000, monoMs: 899_100 },
};

describe("[P2-16] launch runner", () => {
  it("[P2-16] samples queue lag locally against a local app, over ssh against staging, or not at all when told", () => {
    expect(queueLagMode({}, "http://localhost:3000")).toBe("local");
    expect(queueLagMode({}, "http://127.0.0.1:3000")).toBe("local");
    expect(queueLagMode({}, "https://staging.example")).toBe("ssh");
    expect(queueLagMode({ QUEUE_LAG: "off" }, "https://staging.example")).toBe("off");
    expect(() => queueLagMode({ QUEUE_LAG: "maybe" }, "http://localhost:3000")).toThrow(
      /QUEUE_LAG/,
    );
  });

  it("[P2-16] the ssh sampler is the gate's allowlisted queue-lag command; the local one the repo CLI", () => {
    const ssh = queueLagCommand("ssh", () => "talha@203.0.113.7", "/k");
    expect(ssh.file).toBe("ssh");
    expect(ssh.args.slice(-6)).toEqual([
      "sudo",
      "docker",
      "exec",
      "moz-staging-worker-1",
      "node",
      "cli/queue-lag.mjs",
    ]);
    expect(queueLagCommand("local", () => "", "/k")).toEqual({
      file: "pnpm",
      args: [
        "-s",
        "exec",
        "tsx",
        "--import",
        "./scripts/server-only-hook.mjs",
        "scripts/queue-lag.ts",
      ],
    });
  });

  it("[P2-16] writes under .artifacts/P2-16/load by default (UTC stamp), or where LOAD_OUT says", () => {
    expect(launchOutDir({}, new Date("2026-12-06T14:05:09Z"))).toBe(
      ".artifacts/P2-16/load/launch-20261206-140509",
    );
    expect(launchOutDir({ LOAD_OUT: "/tmp/x" }, new Date())).toBe("/tmp/x");
  });

  it("[P2-16] passes with k6 thresholds met, the SSE verdict pass and queue lag under 60 s; lines kept, counts only", () => {
    const v = launchVerdict(base);
    expect(v).toMatchObject({ pass: true, reasons: [], notVerified: [] });
    expect(v.lines).toContain(
      "k6-totals: requests 27000 rate 30.0/s failed 0.00% dropped 0 max-vus 60",
    );
    expect(v.lines).toContain("sse-hold: verdict pass");
    expect(v.lines).not.toContain("sse-hold: 1000 streams started (short 0)");
    expect(v.lines).toContain("queue-lag: samples 2, 5, 3 max 5 s");
    expect(v.lines.at(-1)).toBe("launch: pass");
  });

  it("[P2-16] fails on k6 thresholds, the SSE verdict, lag at the limit or never read; other skipped flows are NOT VERIFIED", () => {
    expect(
      launchVerdict({
        ...base,
        k6Code: 99,
        k6Out: `${K6_OK}\nk6-thresholds: failed dropped_iterations`,
      }).reasons,
    ).toEqual(["k6: thresholds failed (failed dropped_iterations)"]);
    expect(
      launchVerdict({
        ...base,
        sseCode: 1,
        sseOut: "sse-hold: verdict fail: 12 streams short of 1000",
      }).reasons,
    ).toEqual(["sse: 12 streams short of 1000"]);
    expect(launchVerdict({ ...base, lags: [10, 60] }).reasons).toEqual(["queue lag 60 s ≥ 60 s"]);
    expect(launchVerdict({ ...base, lags: [null, null] }).reasons).toEqual([
      "queue lag never read",
    ]);
    // QUEUE_LAG=off: no reading is no evidence, so the run is NOT VERIFIED, never "launch: pass" (review C2, 7 Dec).
    const unsampled = launchVerdict({ ...base, lags: null });
    expect(unsampled.reasons).toEqual([]);
    expect(unsampled.notVerified).toEqual(["queue-lag"]);
    expect(unsampled.lines).toContain("queue-lag: not sampled (QUEUE_LAG=off)");
    expect(unsampled.lines.at(-1)).toBe("launch: NOT VERIFIED (not checked: queue-lag)");
    const both = launchVerdict({
      ...base,
      lags: null,
      k6Out: K6_OK.replace("skipped: none", "skipped: scans"),
    });
    expect(both.notVerified).toEqual(["scans", "queue-lag"]);
    expect(both.lines.at(-1)).toBe(
      "launch: NOT VERIFIED (flows skipped: scans; not checked: queue-lag)",
    );
    const skipped = launchVerdict({
      ...base,
      k6Out: K6_OK.replace("skipped: none", "skipped: scans"),
    });
    expect(skipped.notVerified).toEqual(["scans"]);
    expect(skipped.lines.at(-1)).toBe("launch: NOT VERIFIED (flows skipped: scans)");
    expect(launchVerdict({ ...base, k6Code: 107, k6Out: "" }).reasons).toEqual([
      "k6: exit 107 without a summary",
    ]);
  });

  it("[P5-11] reads the skipped flows from k6's own console line, as k6 writes it to a pipe", () => {
    // k6 2.4.0, `k6 run tests/load/launch.js` without a token file, 23 Dec 2026.
    const line =
      'time="2026-12-23T04:39:13+05:30" level=info msg="k6-flows-skipped: claim,staff,scans" source=console';
    const v = launchVerdict({ ...base, k6Out: K6_OK.replace("k6-flows-skipped: none", line) });
    expect(v.notVerified).toEqual(["claim", "staff", "scans"]);
    expect(v.lines).toContain("k6-flows-skipped: claim,staff,scans");
    expect(v.lines.at(-1)).toBe("launch: NOT VERIFIED (flows skipped: claim,staff,scans)");
  });

  it("[P5-11] a run without load offers, or whose claims were all refused, says nothing about claims", () => {
    const none = launchVerdict({
      ...base,
      k6Out: K6_OK.replace("skipped: none", "skipped: claim").replace(/k6-flow: claim.*\n/, ""),
    });
    expect(none.notVerified).toEqual(["claim"]);
    const refused = launchVerdict({
      ...base,
      k6Out: K6_OK.replace("ok 30 refused 10", "ok 0 refused 40"),
    });
    expect(refused).toMatchObject({ pass: true, notVerified: ["claim (no successful one)"] });
    expect(refused.lines.at(-1)).toBe(
      "launch: NOT VERIFIED (not checked: claim (no successful one))",
    );
  });

  it("[P5-11] fails when claims failed, however well the rest went", () => {
    // Too few to reach k6's own thresholds, which count every request of the run.
    const v = launchVerdict({
      ...base,
      k6Out: K6_OK.replace("n 40 ok 30 refused 10 failed 0", "n 180 ok 30 refused 10 failed 140"),
    });
    expect(v).toMatchObject({ pass: false, reasons: ["claim: 140 failed"] });
    expect(v.lines.at(-1)).toBe("launch: fail (claim: 140 failed)");
  });

  it("[P5-11] nobody claimed, though the mix had offers to claim: claims are not verified", () => {
    const v = launchVerdict({ ...base, k6Out: K6_OK.replace(/k6-flow: claim.*\n/, "") });
    expect(v).toMatchObject({ pass: true, notVerified: ["claim (no successful one)"] });
    expect(v.lines.at(-1)).toBe("launch: NOT VERIFIED (not checked: claim (no successful one))");
  });

  it("[P2-16] calls the timings invalid when the wall clock and the monotonic clock part (laptop slept, WSL clock step)", () => {
    // Seen in the step I dry run: the machine slept ~81 min mid-run and k6 reported an 81-minute request.
    expect(
      launchVerdict({ ...base, clock: { wallMs: 5_000_000, monoMs: 95_000 } }).reasons,
    ).toEqual([
      "clock: wall time and the monotonic clock differ by 4905 s (the machine slept or its clock stepped); timings invalid",
    ]);
    expect(launchVerdict({ ...base, clock: { wallMs: 95_000, monoMs: 90_500 } }).pass).toBe(true);
  });
});
