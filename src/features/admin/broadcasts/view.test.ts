import { describe, expect, it } from "vitest";
import { BROADCAST_MESSAGES } from "@/lib/broadcast-text";
import {
  type BroadcastListRow,
  canCancel,
  type ComposerFields,
  draftProblems,
  groupBroadcasts,
  PREVIEW_PLACEHOLDER,
  previewText,
  reachLine,
  SHOW_DAY_OPTIONS,
  statusBadge,
  whenLine,
} from "./view";

/** [P4-09] step H: the admin Broadcasts page's words and the composer's checks before the step-up. */
const NOW = new Date("2026-12-12T10:00:00Z");
const fields = (over: Partial<ComposerFields> = {}): ComposerFields => ({
  title: "Planned maintenance",
  body: "Tonight from 10pm.",
  when: "now",
  day: "2026-12-13",
  time: "09:00",
  showDays: 7,
  ...over,
});
const row = (over: Partial<BroadcastListRow> = {}): BroadcastListRow => ({
  id: "b1",
  title: "Planned maintenance",
  body: "Tonight from 10pm.",
  status: "scheduled",
  sendAt: new Date("2026-12-13T09:00:00Z"),
  showUntil: new Date("2026-12-20T09:00:00Z"),
  shopsReached: 0,
  recipients: 0,
  cancelledAt: null,
  sentAt: null,
  ...over,
});

describe("[P4-09] broadcasts view", () => {
  it("[P4-09] previewText shows the stored form, or the placeholder while a field is empty", () => {
    expect(previewText({ title: "  ", body: "" })).toEqual(PREVIEW_PLACEHOLDER);
    expect(previewText({ title: " A\nB ", body: " x\r\ny\u202E " })).toEqual({
      title: "A B",
      body: "x\ny",
    });
  });

  it("[P4-09] draftProblems: a good draft passes; empty, long and link-like text is refused per field", () => {
    expect(draftProblems(fields(), NOW)).toMatchObject({ ok: true });
    expect(draftProblems(fields({ title: "", body: "" }), NOW)).toEqual({
      ok: false,
      errors: { title: BROADCAST_MESSAGES.titleMissing, body: BROADCAST_MESSAGES.bodyMissing },
    });
    expect(draftProblems(fields({ title: "x".repeat(61) }), NOW)).toEqual({
      ok: false,
      errors: { title: BROADCAST_MESSAGES.tooLong(60) },
    });
    expect(draftProblems(fields({ body: "See www.example.com" }), NOW)).toEqual({
      ok: false,
      errors: { body: BROADCAST_MESSAGES.link },
    });
  });

  it("[P4-09] draftProblems on a UK schedule: future ok; past, > 30 days and the spring gap refused", () => {
    expect(
      draftProblems(fields({ when: "at", day: "2026-12-13", time: "09:00" }), NOW),
    ).toMatchObject({ ok: true });
    const when = (day: string, time: string, now = NOW): string | undefined => {
      const r = draftProblems(fields({ when: "at", day, time }), now);
      return r.ok ? undefined : r.errors.when;
    };
    expect(when("2026-12-12", "09:59")).toMatch(/passed/);
    expect(when("2027-01-12", "10:01")).toMatch(/30 days/);
    expect(when("2027-03-28", "01:30", new Date("2027-03-20T10:00:00Z"))).toMatch(/doesn't exist/);
    expect(when("", "")).toBeTruthy();
  });

  it("[P4-09] the banner's days run 1 to 14", () => {
    expect(SHOW_DAY_OPTIONS.map((o) => o.value)).toEqual(
      Array.from({ length: 14 }, (_, i) => String(i + 1)),
    );
    expect(SHOW_DAY_OPTIONS[0]?.label).toBe("1 day");
    expect(SHOW_DAY_OPTIONS[6]?.label).toBe("7 days");
  });

  it("[P4-09] the list groups scheduled, sent (a send in progress included) and cancelled, order kept", () => {
    const rows = [
      row({ id: "a", status: "sent" }),
      row({ id: "b", status: "scheduled" }),
      row({ id: "c", status: "cancelled" }),
      row({ id: "d", status: "sending" }),
      row({ id: "e", status: "scheduled" }),
    ];
    const g = groupBroadcasts(rows);
    expect(g.scheduled.map((r) => r.id)).toEqual(["b", "e"]);
    expect(g.sent.map((r) => r.id)).toEqual(["a", "d"]);
    expect(g.cancelled.map((r) => r.id)).toEqual(["c"]);
  });

  it("[P4-09] lines, badge and Cancel per state (UK time)", () => {
    expect(whenLine(row(), NOW)).toBe("Sends 13 Dec, 09:00 · banner until 20 Dec, 09:00");
    expect(statusBadge(row(), NOW).label).toBe("Scheduled");
    expect(canCancel(row(), NOW)).toBe(true);

    const due = row({ sendAt: new Date("2026-12-12T09:59:00Z") });
    expect(whenLine(due, NOW)).toMatch(/^Going out now/);
    expect(statusBadge(due, NOW).label).toBe("Sending");
    expect(canCancel(due, NOW)).toBe(false);

    const sent = row({
      status: "sent",
      sentAt: new Date("2026-12-13T09:00:30Z"),
      shopsReached: 250,
      recipients: 1,
    });
    expect(whenLine(sent, NOW)).toBe("Sent 13 Dec, 09:00 · banner until 20 Dec, 09:00");
    expect(reachLine(sent)).toBe("250 shops reached · 1 recipient");
    expect(reachLine(row({ shopsReached: 1, recipients: 1234 }))).toBe(
      "1 shop reached · 1,234 recipients",
    );
    expect(canCancel(sent, NOW)).toBe(false);

    const cancelled = row({ status: "cancelled", cancelledAt: new Date("2026-12-12T09:30:00Z") });
    expect(whenLine(cancelled, NOW)).toBe("Cancelled 12 Dec, 09:30 · was due 13 Dec, 09:00");
    expect(statusBadge(cancelled, NOW).label).toBe("Cancelled");
    expect(whenLine(row({ status: "sending" }), NOW)).toMatch(/^Sending now/);
  });
});
