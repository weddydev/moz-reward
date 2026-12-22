/**
 * What `scripts/load-profile.ts` makes of a P5-11 run (docs/plans/p5-11.md): the load client's own CPU, the releases
 * seen during a deploy window, and one result. Timings and error rates are recorded, never judged (human, 8 Dec
 * 2026); an error in our code, a lost live event or an unfinished run is a problem. Pure; counts and timings only.
 */
import { k6ConsoleLines } from "./load-launch";
import type { LoadProfile } from "../../tests/load/lib/profiles.js";

// ── the load client's CPU ─────────────────────────────────────────────────────────────────────────────────────

export type CpuTimes = { idle: number; total: number };

/** Every core's times added up (`os.cpus()`). */
export function cpuTimes(cpus: readonly { times: Record<string, number> }[]): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    idle += c.times.idle ?? 0;
    for (const t of Object.values(c.times)) total += t;
  }
  return { idle, total };
}

export function cpuBusyPct(from: CpuTimes, to: CpuTimes): number | null {
  const total = to.total - from.total;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, (1 - (to.idle - from.idle) / total) * 100));
}

/** Above this on average the client itself may be what is slow. */
export const CLIENT_CPU_LIMIT_PCT = 80;

export function clientCpu(samples: readonly number[]): { line: string; bottleneck: boolean } {
  if (samples.length === 0) return { line: "client-cpu: not sampled", bottleneck: false };
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  const bottleneck = avg >= CLIENT_CPU_LIMIT_PCT;
  return {
    line: `client-cpu: samples ${String(samples.length)} avg ${avg.toFixed(0)}% max ${Math.max(...samples).toFixed(0)}%${
      bottleneck
        ? `: THIS MACHINE IS THE BOTTLENECK (≥ ${String(CLIENT_CPU_LIMIT_PCT)}%), don't read the server's numbers`
        : ""
    }`,
    bottleneck,
  };
}

// ── releases seen from outside (C-304) ────────────────────────────────────────────────────────────────────────

/** One look at the landing page: which build answered (a hash of its script names), null = no 200. */
export type ReleaseSample = { at: number; build: string | null };
export type ReleaseChange = { from: string; to: string; start: number; end: number };

/** Same build this many samples in a row = the rollout is over (both replicas answer, so a rollout alternates). */
export const SETTLED_SAMPLES = 12;

/**
 * Finished release changes: from the first sample of another build to the first of the unbroken stretch the new one
 * settled in. A stretch that settles back on the old build is no change. A build with the same scripts can't be told
 * apart, so a server-only change isn't seen (the caller then says NOT VERIFIED).
 */
export function releaseChanges(
  samples: readonly ReleaseSample[],
  settled = SETTLED_SAMPLES,
): ReleaseChange[] {
  const out: ReleaseChange[] = [];
  let stable: string | null = null;
  let start: number | null = null;
  let streak = { build: "", from: 0, n: 0 };
  for (const s of samples) {
    if (s.build === null) continue;
    stable ??= s.build;
    streak =
      streak.build === s.build
        ? { ...streak, n: streak.n + 1 }
        : { build: s.build, from: s.at, n: 1 };
    if (start === null && s.build !== stable) start = s.at;
    if (start !== null && streak.n >= settled) {
      if (streak.build !== stable)
        out.push({ from: stable, to: streak.build, start, end: streak.from });
      stable = streak.build;
      start = null;
    }
  }
  return out;
}

// ── k6's lines ────────────────────────────────────────────────────────────────────────────────────────────────

export type Failure = { class: string; flow: string; status: number; code: string; at: number };

const FAILURE_RE =
  /k6-failure class=([a-z-]+) flow=([a-z-]+) status=(\d+) code=([A-Za-z_]+) at=(\S+?Z)/g;

export function failuresIn(log: string): Failure[] {
  return [...log.matchAll(FAILURE_RE)].map((m) => ({
    class: m[1] ?? "",
    flow: m[2] ?? "",
    status: Number(m[3]),
    code: m[4] ?? "",
    at: Date.parse(m[5] ?? ""),
  }));
}

/** The end-of-run counts by class (every failure, also past the per-VU line cap), or null without a summary. */
export function classCounts(log: string): Record<string, number> | null {
  const line = /^k6-failures: (.+)$/m.exec(log)?.[1];
  if (!line) return null;
  return Object.fromEntries(
    [...line.matchAll(/([a-z-]+) (\d+)/g)].map((m) => [m[1] ?? "", Number(m[2])]),
  );
}

/** `3 × internal approve status 200 code INTERNAL`, most frequent first. */
export function tallyFailures(failures: readonly Failure[]): string[] {
  const n = new Map<string, number>();
  for (const f of failures) {
    const key = `${f.class} ${f.flow} status ${String(f.status)} code ${f.code}`;
    n.set(key, (n.get(key) ?? 0) + 1);
  }
  return [...n]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([key, count]) => `${String(count)} × ${key}`);
}

// ── the result ────────────────────────────────────────────────────────────────────────────────────────────────

export type Part = { code: number; out: string };

export type ProfileRun = {
  profile: LoadProfile;
  k6: Part | null;
  sse: Part | null;
  fanout: Part | null;
  /** null: not sampled; a null sample is a failed read. */
  lags: readonly (number | null)[] | null;
  cpu: readonly number[];
  releases: readonly ReleaseSample[] | null;
  clock: { wallMs: number; monoMs: number };
};

export type ProfileResult = {
  /** Errors in our code, lost events, an unfinished run: exit 1. */
  problems: string[];
  /** What this run can't show: the summary says NOT VERIFIED. */
  notVerified: string[];
  lines: string[];
};

const CORRECTNESS = ["internal", "wrong-data", "broken-flow"];
const CLOCK_SLACK_MS = 5_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const matching = (text: string, re: RegExp): string[] =>
  text.split(/\r?\n/).filter((l) => re.test(l));

function readK6(part: Part, r: ProfileResult): void {
  const out = k6ConsoleLines(part.out);
  r.lines.push(
    ...matching(out, /^k6-(flow|refusals|totals|failures|target|flows-skipped|launch-inputs):/),
  );
  const counts = classCounts(part.out);
  if (part.code !== 0 || counts === null) {
    r.problems.push(`k6 did not finish (exit ${String(part.code)})`);
    return;
  }
  const wrong = CORRECTNESS.filter((c) => (counts[c] ?? 0) > 0);
  if (wrong.length > 0)
    r.problems.push(
      `errors in our code: ${wrong.map((c) => `${c} ${String(counts[c])}`).join(", ")}`,
    );
  // Claim needs offers, which the launch mix has never sent (launch.js).
  const skipped = (/^k6-flows-skipped: ([a-z,-]*)/m.exec(out)?.[1] ?? "")
    .split(",")
    .filter((f) => f !== "" && f !== "claim");
  if (skipped.length > 0) r.notVerified.push(`flows skipped: ${skipped.join(", ")}`);
}

function readSse(part: Part, r: ProfileResult): void {
  r.lines.push(
    ...matching(part.out, /^sse-hold: (streams|reconnects|delivery|probe|verdict)/).map((l) =>
      l.replace("verdict fail:", "targets missed, recorded:"),
    ),
  );
  if (!/^sse-hold: verdict /m.test(part.out)) {
    r.problems.push(`sse-hold did not finish (exit ${String(part.code)})`);
    return;
  }
  const lost = [...part.out.matchAll(/(shop|user): (\d+) probe event\(s\) lost/g)];
  if (lost.length > 0)
    r.problems.push(
      `live events lost: ${lost.map((m) => `${m[1] ?? ""} ${m[2] ?? ""}`).join(", ")}`,
    );
  if (/delivery never measured/.test(part.out)) r.notVerified.push("live delivery not measured");
}

function readFanout(part: Part, r: ProfileResult): void {
  r.lines.push(...matching(part.out, /^load-fanout: (PASS|FAIL|inbox|push)/));
  if (!/^load-fanout: (PASS|FAIL) /m.test(part.out)) {
    r.problems.push(`the fan-out did not finish (exit ${String(part.code)})`);
    return;
  }
  // Its time is a guide; anything else (a member without the notice, a job left, an email sent) is wrong.
  const wrong = [...part.out.matchAll(/^load-fanout: FAIL: (.+)$/gm)]
    .map((m) => m[1] ?? "")
    .filter((reason) => !reason.startsWith("took "));
  if (wrong.length > 0) r.problems.push(`fan-out: ${wrong.join("; ")}`);
}

/** C-304: a deploy and a rollback seen, and not one failed request in the whole run. */
function readReleases(run: ProfileRun, failures: readonly Failure[], r: ProfileResult): void {
  const samples = run.releases ?? [];
  const changes = releaseChanges(samples);
  const unread = samples.filter((s) => s.build === null).length;
  for (const [i, c] of changes.entries()) {
    const inside = failures.filter((f) => f.at >= c.start && f.at <= c.end).length;
    r.lines.push(
      `release-change ${String(i + 1)}: ${c.from} → ${c.to} from ${iso(c.start)} to ${iso(c.end)}, failed requests inside ${String(inside)}`,
    );
  }
  const counts = classCounts(run.k6?.out ?? "");
  const failed = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : null;
  r.lines.push(
    `release-window: changes ${String(changes.length)}, failed requests in the whole run ${failed === null ? "?" : String(failed)}, release probes without an answer ${String(unread)} of ${String(samples.length)}`,
  );
  if ((failed ?? 0) > 0 || unread > 0)
    r.problems.push(
      `C-304 wants no failed request: ${String(failed ?? 0)} failed, ${String(unread)} release probes unanswered`,
    );
  const [first, second] = changes;
  if (!first || !second || second.to !== first.from)
    r.notVerified.push("a deploy and a rollback to the first build were not both seen");
}

export function profileResult(run: ProfileRun): ProfileResult {
  const r: ProfileResult = { problems: [], notVerified: [], lines: [] };
  if (run.k6) readK6(run.k6, r);
  if (run.sse) readSse(run.sse, r);
  if (run.fanout) readFanout(run.fanout, r);
  const failures = failuresIn(run.k6?.out ?? "");
  r.lines.push(...tallyFailures(failures).map((t) => `failure: ${t}`));
  if (run.releases) readReleases(run, failures, r);

  if (run.lags === null) r.notVerified.push("queue lag not sampled");
  else {
    const read = run.lags.filter((l): l is number => l !== null);
    r.lines.push(
      `queue-lag: samples ${String(run.lags.length)} unread ${String(run.lags.length - read.length)} max ${read.length > 0 ? String(Math.max(...read)) : "?"} s (target < 60 s)`,
    );
    if (read.length === 0) r.notVerified.push("queue lag never read");
  }
  const cpu = clientCpu(run.cpu);
  r.lines.push(cpu.line);
  if (cpu.bottleneck) r.notVerified.push("server timings (the client was the bottleneck)");
  if (Math.abs(run.clock.wallMs - run.clock.monoMs) > CLOCK_SLACK_MS)
    r.problems.push("the machine slept or its clock stepped: timings invalid");
  if (run.profile.reduced) r.notVerified.push("the full profile (this run was reduced)");
  r.lines.push(
    r.problems.length > 0
      ? `profile ${run.profile.name}: PROBLEMS: ${r.problems.join("; ")}`
      : `profile ${run.profile.name}: no errors in our code found`,
    ...(r.notVerified.length > 0 ? [`NOT VERIFIED: ${r.notVerified.join("; ")}`] : []),
  );
  return r;
}
