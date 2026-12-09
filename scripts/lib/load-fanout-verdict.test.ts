import { describe, expect, it } from "vitest";
import {
  FANOUT_LIMIT_MS,
  type FanoutSnapshot,
  fanoutOver,
  fanoutVerdict,
  formatMs,
  resultLines,
} from "./load-fanout-verdict";

const done: FanoutSnapshot = {
  status: "sent",
  recipients: 10_000,
  inbox: 10_000,
  pushJobs: 100,
  pushSettled: 100,
  pushDeferred: 0,
  emailRows: 0,
  inboxMs: 42_000,
};

describe("[P3-14] fan-out timer verdict (criterion 4)", () => {
  it("[P3-14] over once sent with every push job settled, or once the send ended without sending", () => {
    expect(fanoutOver(done)).toBe(true);
    expect(fanoutOver({ ...done, status: "sending" })).toBe(false);
    expect(fanoutOver({ ...done, status: "scheduled", recipients: 0, inbox: 0 })).toBe(false);
    expect(fanoutOver({ ...done, pushSettled: 99 })).toBe(false);
    // Quiet hours park push jobs: parked counts as settled (they deliver at 08:00).
    expect(fanoutOver({ ...done, pushDeferred: 100 })).toBe(true);
    for (const status of ["not_sent", "missing", "cancelled"])
      expect(fanoutOver({ ...done, status }), status).toBe(true);
  });

  it("[P3-14] PASS: sent, every member's inbox row, counted once, push settled, no email row, under 10 min", () => {
    expect(fanoutVerdict(done, 10_000, 9 * 60_000)).toEqual({ pass: true, reasons: [] });
  });

  it("[P3-14] FAIL on each miss, with a reason for each", () => {
    const cases: [Partial<FanoutSnapshot>, number, RegExp][] = [
      [{ status: "not_sent" }, 1, /not_sent, not sent/],
      [{ inbox: 9_999, recipients: 9_999 }, 1, /9999 inbox rows, expected 10000/],
      [{ recipients: 10_001 }, 1, /counted 10001 recipients for 10000 inbox rows/],
      [{ pushSettled: 90 }, 1, /10 of 100 push jobs not settled/],
      [{ emailRows: 1 }, 1, /1 email outbox rows \(expected 0\)/],
    ];
    for (const [change, n, reason] of cases) {
      const v = fanoutVerdict({ ...done, ...change }, 10_000, 60_000);
      expect(v.pass, reason.source).toBe(false);
      expect(v.reasons, reason.source).toHaveLength(n);
      expect(v.reasons[0]).toMatch(reason);
    }
    const slow = fanoutVerdict(done, 10_000, FANOUT_LIMIT_MS);
    expect(slow.pass).toBe(false);
    expect(slow.reasons).toEqual(["took 10 min 0.0 s, limit 10 min 0.0 s"]);
    expect(fanoutVerdict({ ...done, inbox: 0, recipients: 0 }, 0, 1).reasons[0]).toMatch(
      /no opted-in member/,
    );
  });

  it("[P3-14] times read as minutes and seconds; the result lines carry counts only", () => {
    expect(formatMs(41_049)).toBe("41.0 s");
    expect(formatMs(9 * 60_000 + 58_200)).toBe("9 min 58.2 s");
    expect(formatMs(-5)).toBe("0.0 s");
    const lines = resultLines(done, 10_000, 61_000, fanoutVerdict(done, 10_000, 61_000));
    expect(lines[0]).toBe("load-fanout: PASS 10000 members in 1 min 1.0 s (limit 10 min 0.0 s)");
    expect(lines.join("\n")).toMatch(/email outbox rows 0/);
    expect(lines.join("\n")).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);
    const failed = resultLines(
      { ...done, emailRows: 2 },
      10_000,
      1,
      fanoutVerdict({ ...done, emailRows: 2 }, 10_000, 1),
    );
    expect(failed[0]).toMatch(/^load-fanout: FAIL /);
    expect(failed.at(-1)).toBe("load-fanout: FAIL: 2 email outbox rows (expected 0)");
  });
});
