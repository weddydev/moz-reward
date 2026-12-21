import { describe, expect, it } from "vitest";
import {
  clockName,
  defaultSchedule,
  historyLine,
  pushPreviewBody,
  quietEndTime,
  quietHoursNote,
  statusView,
} from "./view";

const at = (iso: string): Date => new Date(iso);
const NOW = at("2026-12-08T09:00:00Z");

describe("[P3-08] the Announcements page's words", () => {
  const base = {
    sendAt: at("2026-12-09T14:05:00Z"),
    sentAt: null,
    cancelledAt: null,
    recipientCount: 0,
  };

  it("says what happened to each announcement (UK time, member counts)", () => {
    expect(historyLine({ ...base, status: "scheduled" }, NOW)).toBe("Sends 9 Dec, 14:05");
    expect(historyLine({ ...base, status: "scheduled" }, base.sendAt)).toBe("Going out now");
    expect(historyLine({ ...base, status: "sending", recipientCount: 100 }, NOW)).toBe(
      "Sending now · 100 members so far",
    );
    expect(
      historyLine(
        {
          ...base,
          status: "sent",
          sentAt: at("2026-12-09T14:06:00Z"),
          recipientCount: 1,
        },
        NOW,
      ),
    ).toBe("Sent 9 Dec, 14:06 · 1 member");
    expect(historyLine({ ...base, status: "sent", recipientCount: 1234 }, NOW)).toBe(
      "Sent 9 Dec, 14:05 · 1,234 members",
    );
    expect(
      historyLine({ ...base, status: "cancelled", cancelledAt: at("2026-12-08T09:00:00Z") }, NOW),
    ).toBe("Cancelled 8 Dec, 09:00");
    expect(historyLine({ ...base, status: "not_sent" }, NOW)).toMatch(
      /^Not sent 9 Dec, 14:05: your plan/,
    );
  });

  it("names the year for a row from another UK year (P3-C close D7)", () => {
    const lastYear = { ...base, sendAt: at("2025-12-09T14:05:00Z") };
    expect(historyLine({ ...lastYear, status: "sent", recipientCount: 2 }, NOW)).toBe(
      "Sent 9 Dec 2025, 14:05 · 2 members",
    );
    expect(historyLine({ ...lastYear, status: "cancelled" }, NOW)).toBe(
      "Cancelled 9 Dec 2025, 14:05",
    );
    expect(historyLine({ ...lastYear, status: "not_sent" }, NOW)).toMatch(
      /^Not sent 9 Dec 2025, 14:05:/,
    );
    // New Year's Eve 23:30 UK is still last year in the UK at 00:10 on 1 Jan.
    const newYear = at("2027-01-01T00:10:00Z");
    expect(
      historyLine(
        { ...base, status: "sent", sentAt: at("2026-12-31T23:30:00Z"), recipientCount: 1 },
        newYear,
      ),
    ).toBe("Sent 31 Dec 2026, 23:30 · 1 member");
  });

  it("[P5-06] M1: an 18+ only send shows no member count (it would give away the shop's 18+ count)", () => {
    const sentAt = at("2026-12-09T14:06:00Z");
    expect(historyLine({ ...base, status: "sent", sentAt, recipientCount: null }, NOW)).toBe(
      "Sent 9 Dec, 14:06",
    );
    expect(historyLine({ ...base, status: "sending", recipientCount: null }, NOW)).toBe(
      "Sending now",
    );
  });

  it("badges a due scheduled row as sending", () => {
    expect(statusView({ ...base, status: "scheduled" }, NOW).label).toBe("Scheduled");
    expect(statusView({ ...base, status: "scheduled" }, base.sendAt).label).toBe("Sending");
    expect(statusView({ ...base, status: "not_sent" }, NOW).label).toBe("Not sent");
  });

  it("previews the push as the dispatcher writes it", () => {
    expect(pushPreviewBody("Brew & Bloom", "Live jazz\n\nfrom 7pm")).toBe(
      "Brew & Bloom: Live jazz from 7pm",
    );
    expect(pushPreviewBody("Brew & Bloom", "  ")).toBe("Brew & Bloom: Your message");
  });

  it("starts a schedule at the next whole hour at least an hour away, in UK time (GMT and BST)", () => {
    expect(defaultSchedule(at("2026-12-06T14:20:00Z"))).toEqual({
      day: "2026-12-06",
      time: "16:00",
    });
    expect(defaultSchedule(at("2026-12-06T14:00:00Z"))).toEqual({
      day: "2026-12-06",
      time: "15:00",
    });
    // BST: 13:20 UTC is 14:20 UK.
    expect(defaultSchedule(at("2026-07-06T13:20:00Z"))).toEqual({
      day: "2026-07-06",
      time: "16:00",
    });
    expect(defaultSchedule(at("2026-12-06T23:30:00Z"))).toEqual({
      day: "2026-12-07",
      time: "01:00",
    });
  });

  it("notes quiet hours for a picked time from 21:00 to 07:59 UK, on both DST change days", () => {
    expect(quietHoursNote("2026-12-09", "20:59")).toBeNull();
    expect(quietHoursNote("2026-12-09", "21:00")).toMatch(/quiet hours/);
    expect(quietHoursNote("2026-12-09", "07:59")).toMatch(/quiet hours/);
    expect(quietHoursNote("2026-12-09", "08:00")).toBeNull();
    expect(quietHoursNote("2026-03-29", "07:30")).toMatch(/quiet hours/);
    expect(quietHoursNote("2026-03-29", "08:00")).toBeNull();
    expect(quietHoursNote("2026-10-25", "07:59")).toMatch(/quiet hours/);
    expect(quietHoursNote("2026-10-25", "08:00")).toBeNull();
    expect(quietHoursNote("2026-12-09", "")).toBeNull();
  });
});

describe("[DI-03] the Announcements page on the shop's own clock", () => {
  it("names the clock, and starts the schedule on it", () => {
    expect(clockName("GB")).toBe("UK");
    expect(clockName("SA")).toBe("Saudi Arabia");
    // 14:20 UTC is 19:50 in India: the next whole hour at least an hour away is 21:00 there.
    expect(defaultSchedule(at("2026-12-06T14:20:00Z"), "IN")).toEqual({
      day: "2026-12-06",
      time: "21:00",
    });
    expect(defaultSchedule(at("2026-12-06T21:30:00Z"), "SA")).toEqual({
      day: "2026-12-07",
      time: "02:00",
    });
  });

  it("history reads the shop's time", () => {
    const row = {
      status: "scheduled" as const,
      sendAt: at("2026-12-09T05:00:00Z"),
      sentAt: null,
      cancelledAt: null,
      recipientCount: 0,
    };
    expect(historyLine(row, NOW, "PK")).toBe("Sends 9 Dec, 10:00");
    expect(historyLine(row, NOW)).toBe("Sends 9 Dec, 05:00");
  });

  it("quiet hours are the UK's, told in the shop's time (winter and summer)", () => {
    expect(quietEndTime(NOW)).toBe("08:00");
    expect(quietEndTime(NOW, "SA")).toBe("11:00");
    expect(quietEndTime(at("2026-07-08T09:00:00Z"), "SA")).toBe("10:00");
    // 10:00 in Karachi is 05:00 in the UK; 14:00 is 09:00 there.
    expect(quietHoursNote("2026-12-09", "10:00", "PK")).toBe(
      "That's in quiet hours: it reaches inboxes then, and phones at 13:00.",
    );
    expect(quietHoursNote("2026-12-09", "14:00", "PK")).toBeNull();
    expect(quietHoursNote("2026-12-09", "22:00", "PK")).toBeNull();
    expect(quietHoursNote("2026-12-09", "21:00")).toBe(
      "That's in quiet hours (21:00 to 08:00): it reaches inboxes then, and phones at 08:00.",
    );
  });
});
