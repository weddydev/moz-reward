/**
 * `pnpm test:load:launch` logic (P2-16 step I, AC4): k6 `tests/load/launch.js` and `tests/load/sse-hold.ts` run
 * together while the queue lag is sampled (TESTING §5: < 60 s), and one verdict comes out. On staging (step N) the
 * lag is read over SSH with the gate's allowlisted command (scripts/lib/gate-staging.ts REMOTE.queueLag, F1);
 * against a local `pnpm start` (the dry run) with the repo's queue-lag CLI. Counts and timings only.
 */
import { sshArgs } from "./gate-staging";
import { parseQueueLag } from "./queue-lag-lines";

export type QueueLagMode = "ssh" | "local" | "off";

export function queueLagMode(
  env: Readonly<Record<string, string | undefined>>,
  baseUrl: string,
): QueueLagMode {
  const asked = env.QUEUE_LAG;
  if (asked !== undefined && asked !== "") {
    if (asked === "ssh" || asked === "local" || asked === "off") return asked;
    throw new Error("QUEUE_LAG must be ssh, local or off");
  }
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseUrl) ? "local" : "ssh";
}

export function queueLagCommand(
  mode: Exclude<QueueLagMode, "off">,
  target: () => string,
  knownHosts: string,
): { file: string; args: string[] } {
  if (mode === "ssh") return { file: "ssh", args: sshArgs(target(), "queueLag", knownHosts) };
  return {
    file: "pnpm",
    args: [
      "-s",
      "exec",
      "tsx",
      "--import",
      "./scripts/server-only-hook.mjs",
      "scripts/queue-lag.ts",
    ],
  };
}

/** Reads one sample's worst lag from the CLI's output (it prints on stderr; both streams are read). */
export const lagFrom = (stdout: string, stderr: string): number | null =>
  parseQueueLag(`${stdout}\n${stderr}`);

export function launchOutDir(env: Readonly<Record<string, string | undefined>>, now: Date): string {
  if (env.LOAD_OUT) return env.LOAD_OUT;
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `.artifacts/P2-16/load/launch-${stamp}`;
}

export type LaunchResult = {
  k6Code: number;
  k6Out: string;
  sseCode: number;
  sseOut: string;
  /** null when sampling was off; a null sample is a failed read. */
  lags: (number | null)[] | null;
  maxLagSec: number;
  /** The run's length by the wall clock and by the monotonic clock (process.hrtime). */
  clock: { wallMs: number; monoMs: number };
};

/** Seconds the two clocks may part over a run (WSL2 steps its clock ~3 s at a time, KI-311). */
const CLOCK_SLACK_MS = 5_000;

/** k6 writes a script's `console.log` as `time="…" level=info msg="<line>" source=console`: back to the bare line. */
export const k6ConsoleLines = (out: string): string =>
  out.replace(/^time="[^"]*" level=[a-z]+ msg="(.*)" source=console\r?$/gm, "$1");

/** The claim line's counts, or null when nobody claimed (k6 leaves out a flow without a request). */
function claimCounts(k6Out: string): { ok: number; failed: number } | null {
  const m = /^k6-flow: claim n \d+ ok (\d+) refused \d+ failed (\d+) /m.exec(k6Out);
  return m && { ok: Number(m[1]), failed: Number(m[2]) };
}

/**
 * What launch.js (its `k6ConsoleLines`) didn't run or didn't prove: a run's verdict is then NOT VERIFIED for it.
 * `mix`: the run sends the 70/20/10 mix, the only part that claims (a P5-11 profile may leave it out).
 */
export function unprovenFlows(k6Out: string, mix = true): { skipped: string[]; claim: string[] } {
  const skipped = (/^k6-flows-skipped: (.*)$/m.exec(k6Out)?.[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== "none" && (mix || s !== "claim"));
  // Refusals alone (every offer claimed by an earlier run) prove nothing about claims, as in the smoke (P3-14 step
  // K), and neither does a run in which nobody claimed.
  const proven = !mix || skipped.includes("claim") || (claimCounts(k6Out)?.ok ?? 0) > 0;
  return { skipped, claim: proven ? [] : ["claim (no successful one)"] };
}

const linesStarting = (text: string, re: RegExp): string[] =>
  text.split(/\r?\n/).filter((l) => re.test(l));

export function launchVerdict(r: LaunchResult): {
  pass: boolean;
  reasons: string[];
  notVerified: string[];
  lines: string[];
} {
  const reasons: string[] = [];
  const k6Out = k6ConsoleLines(r.k6Out);
  const k6Lines = linesStarting(
    k6Out,
    /^k6-(flow|refusals|totals|thresholds|flows-skipped|launch-inputs):/,
  );
  const sseLines = linesStarting(
    r.sseOut,
    /^sse-hold: (streams|reconnects|delivery|probe|verdict)/,
  );
  if (r.k6Code !== 0) {
    const t = [...r.k6Out.matchAll(/^k6-thresholds: (.+)$/gm)].at(-1)?.[1];
    reasons.push(
      t && t !== "all passed"
        ? `k6: thresholds failed (${t})`
        : `k6: exit ${String(r.k6Code)} without a summary`,
    );
  }
  // Claims are too few to reach k6's thresholds, which count every request of the run.
  const claimsFailed = claimCounts(k6Out)?.failed ?? 0;
  if (claimsFailed > 0) reasons.push(`claim: ${String(claimsFailed)} failed`);
  if (r.sseCode !== 0) {
    const fail = /^sse-hold: verdict fail: (.+)$/m.exec(r.sseOut)?.[1];
    reasons.push(`sse: ${fail ?? `exit ${String(r.sseCode)} without a verdict`}`);
  }
  const drift = Math.abs(r.clock.wallMs - r.clock.monoMs);
  if (drift > CLOCK_SLACK_MS)
    reasons.push(
      `clock: wall time and the monotonic clock differ by ${String(Math.round(drift / 1000))} s (the machine slept or its clock stepped); timings invalid`,
    );
  const lines = [...k6Lines, ...sseLines];
  if (r.lags !== null) {
    const read = r.lags.filter((l): l is number => l !== null);
    const worst = read.length > 0 ? Math.max(...read) : null;
    lines.push(
      `queue-lag: samples ${r.lags.map((l) => (l === null ? "?" : String(l))).join(", ")} max ${
        worst === null ? "?" : String(worst)
      } s`,
    );
    if (worst === null) reasons.push("queue lag never read");
    else if (worst >= r.maxLagSec)
      reasons.push(`queue lag ${String(worst)} s ≥ ${String(r.maxLagSec)} s`);
  } else lines.push("queue-lag: not sampled (QUEUE_LAG=off)");
  const { skipped, claim } = unprovenFlows(k6Out);
  // No queue-lag reading (QUEUE_LAG=off) is no evidence: NOT VERIFIED, never "launch: pass" (review C2, 7 Dec).
  const unchecked = [...claim, ...(r.lags === null ? ["queue-lag"] : [])];
  const pass = reasons.length === 0;
  const why = [
    ...(skipped.length > 0 ? [`flows skipped: ${skipped.join(",")}`] : []),
    ...(unchecked.length > 0 ? [`not checked: ${unchecked.join(",")}`] : []),
  ];
  lines.push(
    !pass
      ? `launch: fail (${reasons.join("; ")})`
      : why.length > 0
        ? `launch: NOT VERIFIED (${why.join("; ")})`
        : "launch: pass",
  );
  return { pass, reasons, notVerified: [...skipped, ...unchecked], lines };
}
