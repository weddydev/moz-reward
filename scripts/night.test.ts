import { describe, expect, it } from "vitest";
import {
  batonAllows,
  decide,
  emptyOutcome,
  LIMITS,
  newestExtensionBinary,
  parseArgs,
  parseStatus,
  readStreamLine,
  resetFromText,
  stopTimes,
  type LoopState,
  type Next,
  type Outcome,
  type Status,
} from "./night";

const MIN = 60_000;
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m, 0, 0); // local time, Dec 2026
const fresh: LoopState = { sessions: 0, noProgress: 0, waitCi: 0 };
const expectNext = (next: Next, kind: Next["kind"], why: RegExp) => {
  expect(next.kind).toBe(kind);
  expect(next.why).toMatch(why);
};

describe("[P0-17] night driver: options and stop times", () => {
  it("defaults to a 07:30 soft stop, 20 min grace, 40 sessions", () => {
    expect(parseArgs([])).toEqual({ until: "07:30", graceMin: 20, maxSessions: 40, dryRun: false });
    expect(
      parseArgs(["--until", "06:00", "--grace", "15", "--max-sessions", "2", "--dry-run"]),
    ).toEqual({
      until: "06:00",
      graceMin: 15,
      maxSessions: 2,
      dryRun: true,
    });
  });

  it("refuses bad or unknown options", () => {
    expect(() => parseArgs(["--until", "7:30"])).toThrow(/HH:MM/);
    expect(() => parseArgs(["--until", "24:00"])).toThrow(/HH:MM/);
    expect(() => parseArgs(["--grace", "90"])).toThrow(/grace/);
    expect(() => parseArgs(["--max-sessions", "0"])).toThrow(/max-sessions/);
    expect(() => parseArgs(["--until"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--fast"])).toThrow(/unknown option/);
  });

  it("stops at the next 07:30: the same morning after midnight, tomorrow when started in the evening", () => {
    expect(stopTimes(at(3, 0, 10), "07:30", 20)).toEqual({
      soft: at(3, 7, 30).getTime(),
      hard: at(3, 7, 50).getTime(),
    });
    expect(stopTimes(at(2, 22, 0), "07:30", 20).soft).toBe(at(3, 7, 30).getTime());
    expect(stopTimes(at(3, 7, 30), "07:30", 0).soft).toBe(at(4, 7, 30).getTime()); // exactly at: tomorrow
  });
});

describe("[P0-17] night driver: reading a session's stream-json", () => {
  const now = at(3, 2, 0);
  const feed = (lines: unknown[]) =>
    lines.reduce<Outcome>(
      (o, l) => readStreamLine(o, typeof l === "string" ? l : JSON.stringify(l), now),
      emptyOutcome(),
    );

  it("takes the session id and a finished result", () => {
    const o = feed([
      { type: "system", subtype: "init", session_id: "abc-123" },
      { type: "result", subtype: "success", is_error: false, result: "ok", session_id: "abc-123" },
    ]);
    expect(o).toMatchObject({
      sessionId: "abc-123",
      gotResult: true,
      isError: false,
      limited: false,
    });
  });

  it("a rejected rate_limit_event is a usage limit with its reset (seconds → ms); a warning is not", () => {
    const warn = feed([
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed_warning", resetsAt: 1796436000 },
      },
    ]);
    expect(warn.limited).toBe(false);
    const o = feed([
      {
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", resetsAt: 1796436000, rateLimitType: "five_hour" },
      },
      { type: "result", is_error: true, result: "You've hit your limit · resets 7:30am" },
    ]);
    expect(o).toMatchObject({ limited: true, resetsAt: 1796436000 * 1000, gotResult: true });
  });

  it("an error result naming the limit counts even without the event, reset parsed from the text", () => {
    const o = feed([
      {
        type: "result",
        is_error: true,
        result: "Claude usage limit reached. Your limit resets 5am",
      },
    ]);
    expect(o).toMatchObject({ limited: true, resetsAt: at(3, 5, 0).getTime() });
  });

  it("ignores tool output and non-JSON lines that quote limit wording, and login errors are not limits", () => {
    const o = feed([
      "Ignoring 34 permissions.allow entries … usage limit reached",
      {
        type: "user",
        message: { content: [{ type: "tool_result", content: "usage limit reached|1796436000" }] },
      },
    ]);
    expect(o.limited).toBe(false);
    expect(
      feed([{ type: "result", is_error: true, result: "Invalid API key · Please run /login" }])
        .limited,
    ).toBe(false);
  });

  it("reads reset times from limit text: epoch, 12 h and 24 h clock, next occurrence", () => {
    expect(resetFromText("Claude AI usage limit reached|1796436000", now)).toBe(1796436000 * 1000);
    expect(resetFromText("limit reached|1796436000123", now)).toBe(1796436000123);
    expect(resetFromText("resets 3am", now)).toBe(at(3, 3, 0).getTime());
    expect(resetFromText("resets at 1:30am", now)).toBe(at(4, 1, 30).getTime()); // already past: tomorrow
    expect(resetFromText("resets 12am", now)).toBe(at(4, 0, 0).getTime());
    expect(resetFromText("resets 7:15pm", now)).toBe(at(3, 19, 15).getTime());
    expect(resetFromText("resets 07:30", now)).toBe(at(3, 7, 30).getTime());
    expect(resetFromText("limit reached, try later", now)).toBeNull();
    expect(resetFromText("resets 25:00", now)).toBeNull();
  });

  it("reads the status word a session wrote", () => {
    expect(parseStatus("CONTINUE\n")).toBe("CONTINUE");
    expect(parseStatus("wait_ci P2-09 CI 123 running")).toBe("WAIT_CI");
    expect(parseStatus("DONE")).toBe("DONE");
    expect(parseStatus("HANDOFF_DONE")).toBe("HANDOFF_DONE");
    expect(parseStatus("finished")).toBeNull();
    expect(parseStatus(null)).toBeNull();
  });
});

describe("[P0-17] night driver: what happens after a session", () => {
  const soft = at(3, 7, 30).getTime();
  const hard = at(3, 7, 50).getTime();
  const now = at(3, 2, 0).getTime();
  const run = (
    over: Partial<{
      now: number;
      state: LoopState;
      outcome: Partial<Outcome>;
      status: Status | null;
      progressed: boolean;
      stopRequested: boolean;
      maxSessions: number;
    }> = {},
  ) =>
    decide({
      now: over.now ?? now,
      soft,
      hard,
      state: over.state ?? fresh,
      maxSessions: over.maxSessions ?? 40,
      outcome: { ...emptyOutcome(), gotResult: true, sessionId: "s1", ...over.outcome },
      status: over.status === undefined ? "CONTINUE" : over.status,
      progressed: over.progressed ?? true,
      stopRequested: over.stopRequested ?? false,
    });

  it("a finished task with a push starts the next fresh session at once and clears the counters", () => {
    const r = run({ state: { sessions: 4, noProgress: 2, waitCi: 3 } });
    expect(r.next).toEqual({ kind: "work", afterMs: 0, resumeId: null, why: "next session" });
    expect(r.state).toEqual({ sessions: 5, noProgress: 0, waitCi: 0 });
  });

  it("a usage limit sleeps until the reset + 2 min and resumes the cut-off session, without counting it as a failure", () => {
    const reset = at(3, 4, 0).getTime();
    const r = run({
      outcome: { limited: true, resetsAt: reset, gotResult: false },
      status: null,
      progressed: false,
      state: { sessions: 1, noProgress: 2, waitCi: 0 },
    });
    expect(r.next).toMatchObject({
      kind: "work",
      afterMs: reset + LIMITS.limitPadMs - now,
      resumeId: "s1",
    });
    expect(r.state.noProgress).toBe(2);
  });

  it("a usage limit with no known reset polls every 15 min", () => {
    const r = run({ outcome: { limited: true, resetsAt: null }, status: null });
    expect(r.next).toMatchObject({ kind: "work", afterMs: 15 * MIN, resumeId: "s1" });
    expect(r.next.why).toMatch(/polling/);
  });

  it("a limit that resets between the soft and hard stop hands off then; one after the hard stop ends the night", () => {
    const r = run({ outcome: { limited: true, resetsAt: at(3, 7, 35).getTime() }, status: null });
    expect(r.next).toMatchObject({ kind: "handoff", afterMs: at(3, 7, 37).getTime() - now });
    const weekly = run({
      outcome: { limited: true, resetsAt: at(5, 7, 30).getTime() },
      status: null,
    });
    expect(weekly.next.kind).toBe("stop");
    expect(weekly.next.why).toMatch(/after the stop time/);
  });

  it("hands off at the soft stop, on DONE, on the session cap and when the human asked", () => {
    expect(run({ now: soft }).next).toMatchObject({ kind: "handoff", why: "soft stop reached" });
    expectNext(run({ status: "DONE" }).next, "handoff", /nothing left/);
    expectNext(run({ maxSessions: 1 }).next, "handoff", /session cap/);
    expect(run({ stopRequested: true }).next).toMatchObject({
      kind: "handoff",
      why: "stopped by the human",
    });
  });

  it("three sessions in a row that push nothing end the night (no usage burnt in a loop)", () => {
    let state = fresh;
    const kinds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = run({ state, progressed: false });
      state = r.state;
      kinds.push(r.next.kind);
    }
    expect(kinds).toEqual(["work", "work", "handoff"]);
  });

  it("WAIT_CI sleeps 10 min, gives up after 80 min of no progress, and never sleeps past the soft stop", () => {
    expect(run({ status: "WAIT_CI", progressed: false }).next).toMatchObject({
      kind: "work",
      afterMs: 10 * MIN,
    });
    expect(
      run({
        status: "WAIT_CI",
        progressed: false,
        state: { sessions: 9, noProgress: 0, waitCi: 8 },
      }).next,
    ).toMatchObject({ kind: "handoff" });
    expectNext(
      run({ status: "WAIT_CI", now: soft - 5 * MIN }).next,
      "handoff",
      /soft stop comes first/,
    );
  });

  it("a session cut off without a result is resumed after 2 min; one that finished without a status starts fresh", () => {
    expect(run({ status: null, outcome: { gotResult: false } }).next).toMatchObject({
      kind: "work",
      afterMs: 2 * MIN,
      resumeId: "s1",
    });
    expect(run({ status: null }).next).toMatchObject({ kind: "work", resumeId: null });
  });

  it("a logged-out CLI ends the night at once", () => {
    const r = run({
      outcome: { isError: true, resultText: "Invalid API key · Please run /login" },
      status: null,
    });
    expectNext(r.next, "stop", /not logged in/);
  });
});

describe("[P0-17] night driver: preflight helpers", () => {
  it("the baton allows a night run when free or held by this developer, not by the other", () => {
    expect(batonAllows("# P\nBaton: free — last held by X\n", "talha.syed")).toBe(true);
    expect(batonAllows("Baton: held by talha.syed (night run) since 3 Dec", "talha.syed")).toBe(
      true,
    );
    expect(batonAllows("Baton: held by Syedbadeshah76 since 3 Dec", "talha.syed")).toBe(false);
    expect(batonAllows("no baton line", "talha.syed")).toBe(false);
  });

  it("picks the newest CLI bundled with the editor extension (numeric, not text, order)", () => {
    const d = (v: string) =>
      `/h/.vscode/extensions/anthropic.claude-code-${v}-darwin-arm64/resources/native-binary/claude`;
    expect(newestExtensionBinary([d("2.1.99"), d("2.1.334"), d("2.1.330")])).toBe(d("2.1.334"));
    expect(newestExtensionBinary([])).toBeNull();
  });
});
