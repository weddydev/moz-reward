import { describe, expect, it } from "vitest";
import {
  type ProfileRun,
  type ReleaseSample,
  classCounts,
  clientCpu,
  cpuBusyPct,
  cpuTimes,
  failuresIn,
  profileResult,
  releaseChanges,
  tallyFailures,
} from "./load-profile";
import { profileFor } from "../../tests/load/lib/profiles.js";

const CLEAN = "k6-failures: internal 0 wrong-data 0 broken-flow 0 overload 0 limited 0";
const K6 = (failures = CLEAN) =>
  [
    'time="2026-12-23T04:39:13+05:30" level=info msg="k6-flows-skipped: none" source=console',
    "k6-flow: landing n 10 ok 10 refused 0 failed 0 p95 80ms p99 90ms",
    "k6-flow: claim n 4 ok 3 refused 1 failed 0 p95 80ms p99 90ms",
    "k6-totals: requests 10 rate 5.0/s failed 0.00% dropped 0 max-vus 10",
    failures,
    "k6-target: actions p95 412ms (target < 300ms) missed, recorded",
  ].join("\n");

const run = (over: Partial<ProfileRun> = {}): ProfileRun => ({
  profile: profileFor("peak2x", {}),
  k6: { code: 0, out: K6() },
  sse: null,
  fanout: null,
  lags: [0, 3, null],
  cpu: [20, 30],
  releases: null,
  clock: { wallMs: 60_000, monoMs: 60_010 },
  ...over,
});

/** One sample every 5 s: `"AAB-"` = builds A, A, B, then no answer. */
const samples = (text: string): ReleaseSample[] =>
  Array.from(text, (c, i) => ({ at: i * 5_000, build: c === "-" ? null : c }));

describe("[P5-11] load profile result", () => {
  it("[P5-11] a missed target is recorded and the run stays clean", () => {
    const r = profileResult(run());
    expect(r.problems).toEqual([]);
    expect(r.notVerified).toEqual([]);
    expect(r.lines).toContain("k6-target: actions p95 412ms (target < 300ms) missed, recorded");
    expect(r.lines).toContain("queue-lag: samples 3 unread 1 max 3 s (target < 60 s)");
    expect(r.lines.at(-1)).toBe("profile peak2x: no errors in our code found");
  });

  it("[P5-11] INTERNAL answers, wrong data and broken flows are problems and are listed; overload is not", () => {
    const line = (cls: string, flow: string, status: number, code: string) =>
      `time="x" msg="k6-failure class=${cls} flow=${flow} status=${String(status)} code=${code} at=2026-12-23T04:00:00.000Z" source=console`;
    const out = [
      line("internal", "approve", 200, "INTERNAL"),
      line("internal", "approve", 200, "INTERNAL"),
      line("wrong-data", "wallet", 200, "none"),
      K6("k6-failures: internal 2 wrong-data 1 broken-flow 0 overload 7 limited 0"),
    ].join("\n");
    const r = profileResult(run({ k6: { code: 0, out } }));
    expect(r.problems).toEqual(["errors in our code: internal 2, wrong-data 1"]);
    expect(r.lines).toContain("failure: 2 × internal approve status 200 code INTERNAL");
    expect(failuresIn(out)).toHaveLength(3);
    expect(tallyFailures(failuresIn(out))[1]).toBe("1 × wrong-data wallet status 200 code none");
    const busy = K6("k6-failures: internal 0 wrong-data 0 broken-flow 0 overload 7 limited 2");
    expect(profileResult(run({ k6: { code: 0, out: busy } })).problems).toEqual([]);
  });

  it("[P5-11] a k6 that stopped early or gave no summary is a problem, never clean", () => {
    expect(profileResult(run({ k6: { code: 107, out: K6() } })).problems[0]).toMatch(/exit 107/);
    expect(profileResult(run({ k6: { code: 0, out: "" } })).problems[0]).toMatch(/did not finish/);
    expect(classCounts("nothing")).toBeNull();
  });

  it("[P5-11] a profile with the mix says when nobody claimed; one without it has no claims to prove", () => {
    const out = K6().replace(/k6-flow: claim.*\n/, "");
    const unproven = (name: string, k6Out: string) =>
      profileResult(run({ profile: profileFor(name, {}), k6: { code: 0, out: k6Out } }))
        .notVerified;
    expect(unproven("peak2x", out)).toEqual(["claim (no successful one)"]);
    expect(unproven("scans", out)).toEqual([]);
    const skipped = out.replace("skipped: none", "skipped: claim");
    expect(unproven("peak2x", skipped)).toEqual(["flows skipped: claim"]);
    expect(unproven("scans", skipped)).toEqual([]);
  });

  it("[P5-11] says what a run can't show: reduced, no queue lag, skipped flows, the client as bottleneck", () => {
    const r = profileResult(
      run({
        profile: profileFor("peak2x", { DURATION: "20s" }),
        k6: { code: 0, out: K6().replace("skipped: none", "skipped: claim,staff") },
        lags: null,
        cpu: [95, 90],
      }),
    );
    expect(r.lines).toContain("k6-flows-skipped: claim,staff");
    expect(r.notVerified).toEqual([
      "flows skipped: claim, staff",
      "queue lag not sampled",
      "server timings (the client was the bottleneck)",
      "the full profile (this run was reduced)",
    ]);
  });

  it("[P5-11] streams: slow delivery is recorded, a lost live event is a problem", () => {
    const sse = (verdict: string) => ({
      code: 1,
      out: `sse-hold: streams target 1000 opened 1000\nsse-hold: verdict ${verdict}`,
    });
    const slow = profileResult(run({ sse: sse("fail: shop delivery p95 4000 ms ≥ 3000 ms") }));
    expect(slow.problems).toEqual([]);
    expect(slow.lines.join("\n")).toContain("targets missed, recorded: shop delivery p95 4000 ms");
    const lost = profileResult(run({ sse: sse("fail: user: 2 probe event(s) lost") }));
    expect(lost.problems).toEqual(["live events lost: user 2"]);
    expect(profileResult(run({ sse: { code: 2, out: "" } })).problems[0]).toMatch(/did not finish/);
  });

  it("[P5-11] fan-out: its time is recorded, a member without the notice is a problem", () => {
    const fanout = (reason: string) => ({
      code: 1,
      out: `load-fanout: FAIL 10000 members in 11 min 0.0 s (limit 10 min 0.0 s)\nload-fanout: FAIL: ${reason}`,
    });
    const only = (f: ProfileRun["fanout"]) =>
      profileResult(run({ profile: profileFor("fanout", {}), k6: null, fanout: f })).problems;
    expect(only(fanout("took 11 min 0.0 s, limit 10 min 0.0 s"))).toEqual([]);
    expect(only(fanout("9999 inbox rows, expected 10000"))).toEqual([
      "fan-out: 9999 inbox rows, expected 10000",
    ]);
    expect(only({ code: 1, out: "" })[0]).toMatch(/did not finish/);
  });

  it("[P5-11] a clock that stepped or a machine that slept invalidates the run", () => {
    expect(profileResult(run({ clock: { wallMs: 90_000, monoMs: 60_000 } })).problems[0]).toMatch(
      /slept/,
    );
  });
});

describe("[P5-11] releases seen during a deploy window (C-304)", () => {
  const profile = profileFor("deploy-window", {});

  it("[P5-11] finds a rolling deploy and its rollback, replicas alternating in between", () => {
    const changes = releaseChanges(samples("AAAABABBBBBBAABAAAA"), 4);
    expect(changes).toEqual([
      { from: "A", to: "B", start: 20_000, end: 30_000 },
      { from: "B", to: "A", start: 60_000, end: 75_000 },
    ]);
  });

  it("[P5-11] a blip that settles back is no change, and an unfinished rollout isn't counted", () => {
    expect(releaseChanges(samples("AAAABAAAAA"), 4)).toEqual([]);
    expect(releaseChanges(samples("AAAABB"), 4)).toEqual([]);
    expect(releaseChanges([], 4)).toEqual([]);
  });

  const both = samples(`${"A".repeat(13)}AB${"B".repeat(14)}BA${"A".repeat(14)}`);

  it("[P5-11] both windows seen and nothing failed: clean, each window on its own line", () => {
    const r = profileResult(run({ profile, releases: both }));
    expect(r.problems).toEqual([]);
    expect(r.notVerified).toEqual([]);
    expect(r.lines.filter((l) => l.startsWith("release-change"))).toHaveLength(2);
  });

  it("[P5-11] one failed request of any kind, overload included, or an unanswered probe is a problem", () => {
    const out = [
      `k6-failure class=overload flow=landing status=502 code=none at=${new Date(75_000).toISOString()}`,
      K6("k6-failures: internal 0 wrong-data 0 broken-flow 0 overload 1 limited 0"),
    ].join("\n");
    const r = profileResult(run({ profile, releases: both, k6: { code: 0, out } }));
    expect(r.problems[0]).toMatch(/C-304 wants no failed request: 1 failed/);
    const gap = [...both, { at: 999_000, build: null }];
    expect(profileResult(run({ profile, releases: gap })).problems[0]).toMatch(/1 release probes/);
  });

  it("[P5-11] without both changes C-304 is NOT VERIFIED, however clean the run", () => {
    const r = profileResult(run({ profile, releases: samples("A".repeat(30)) }));
    expect(r.problems).toEqual([]);
    expect(r.notVerified[0]).toMatch(/not both seen/);
  });
});

describe("[P5-11] the load client's CPU", () => {
  it("[P5-11] is read from the difference between two samples over all cores", () => {
    const at = (idle: number, user: number) => [
      { times: { idle, user } },
      { times: { idle, user } },
    ];
    expect(cpuBusyPct(cpuTimes(at(100, 100)), cpuTimes(at(125, 175)))).toBe(75);
    expect(cpuBusyPct(cpuTimes(at(1, 1)), cpuTimes(at(1, 1)))).toBeNull();
  });

  it("[P5-11] says so when this machine was the bottleneck", () => {
    expect(clientCpu([10, 30])).toEqual({
      line: "client-cpu: samples 2 avg 20% max 30%",
      bottleneck: false,
    });
    expect(clientCpu([85, 95]).line).toMatch(/THIS MACHINE IS THE BOTTLENECK/);
    expect(clientCpu([]).line).toBe("client-cpu: not sampled");
  });
});
