import { describe, expect, it } from "vitest";
import { defaultSchedule, historyLine, pushPreviewBody, quietHoursNote, statusView } from "./view";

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
