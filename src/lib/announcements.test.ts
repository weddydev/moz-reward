import { describe, expect, it } from "vitest";
import {
  ANNOUNCEMENT_MESSAGES,
  checkSendTime,
  formatDayTime,
  noticeFits,
  noticeQuota,
  OFFER_NOTICE_MESSAGES,
  offerNoticeLine,
  offerNoticeToast,
  parseSendTime,
  privateOfferReach,
  parseUkSendTime,
  quotaLabel,
  quotaUsedByLabel,
  SHOP_NOTICE_WINDOW_MS,
} from "./announcements";

const at = (iso: string): Date => new Date(iso);
const WEEK = SHOP_NOTICE_WINDOW_MS;

describe("[P3-08] the shop's rolling 7-day notice cap", () => {
  const first = at("2026-12-01T10:00:00Z");
  const second = at("2026-12-03T10:00:00Z");

  it("allows two notices in 7 days and refuses a third", () => {
    expect(noticeFits([], first)).toBe(true);
    expect(noticeFits([first], second)).toBe(true);
    expect(noticeFits([first, second], at("2026-12-05T10:00:00Z"))).toBe(false);
  });

  it("allows a third exactly 7 days after the first, not a millisecond sooner", () => {
    const exact = new Date(first.getTime() + WEEK);
    expect(noticeFits([first, second], exact)).toBe(true);
    expect(noticeFits([first, second], new Date(exact.getTime() - 1))).toBe(false);
  });

  it("the window is 168 hours on DST weeks too (as P3-07's cross-shop cap): the same UK wall time 7 days on", () => {
    // Spring: 10:00 GMT on 25 Mar → 10:00 BST on 1 Apr 2026 is 167 h later, still inside; 11:00 BST is outside.
    const spring = [at("2026-03-25T10:00:00Z"), at("2026-03-26T10:00:00Z")];
    expect(noticeFits(spring, at("2026-04-01T09:00:00Z"))).toBe(false);
    expect(noticeFits(spring, at("2026-04-01T10:00:00Z"))).toBe(true);
    // Autumn: 10:00 BST on 21 Oct → 10:00 GMT on 28 Oct 2026 is 169 h later, already outside.
    const autumn = [at("2026-10-21T09:00:00Z"), at("2026-10-22T09:00:00Z")];
    expect(noticeFits(autumn, at("2026-10-28T09:00:00Z"))).toBe(true);
    expect(noticeFits(autumn, at("2026-10-28T08:59:59Z"))).toBe(false);
  });

  it("a scheduled notice holds its slot: a send now is refused when it would crowd a later window", () => {
    // Two scheduled for 5 and 6 Dec: a notice on 1 Dec shares their window (ending 6 Dec).
    const scheduled = [at("2026-12-05T09:00:00Z"), at("2026-12-06T09:00:00Z")];
    expect(noticeFits(scheduled, at("2026-12-01T10:00:00Z"))).toBe(false);
    // 7 days before the first scheduled one (exactly) no longer shares a window with either.
    expect(noticeFits(scheduled, at("2026-11-28T09:00:00Z"))).toBe(true);
    // One past, one scheduled 6 days later: a notice between them is the third in both windows.
    expect(noticeFits([first, at("2026-12-07T10:00:00Z")], at("2026-12-04T10:00:00Z"))).toBe(false);
    // ...but one after both, 7 days past the first, fits.
    expect(noticeFits([first, at("2026-12-07T10:00:00Z")], at("2026-12-08T10:00:00Z"))).toBe(true);
  });

  it("a notice the same instant as another counts (two at once is two)", () => {
    expect(noticeFits([first, first], first)).toBe(false);
    expect(noticeFits([first], first)).toBe(true);
  });

  it("the quota says how many are left and when the next frees", () => {
    const now = at("2026-12-04T12:00:00Z");
    expect(noticeQuota([], now)).toEqual({ left: 2, freesAt: null });
    expect(noticeQuota([first], now)).toEqual({ left: 1, freesAt: at("2026-12-08T10:00:00Z") });
    expect(noticeQuota([first, second], now)).toEqual({
      left: 0,
      freesAt: at("2026-12-08T10:00:00Z"),
    });
    // Old notices outside the window don't count.
    expect(noticeQuota([at("2026-11-20T10:00:00Z")], now)).toEqual({ left: 2, freesAt: null });
  });

  it("a scheduled notice uses a slot now, and frees only when the windows it holds have passed", () => {
    const now = at("2026-12-04T12:00:00Z");
    const q = noticeQuota([at("2026-12-06T09:00:00Z")], now);
    expect(q.left).toBe(1);
    expect(q.freesAt).toEqual(at("2026-12-13T09:00:00Z"));
  });

  it("labels the quota like the compose page shows it", () => {
    expect(quotaLabel({ left: 2, freesAt: null })).toBe("2 of 2 left");
    expect(quotaLabel({ left: 1, freesAt: at("2026-12-09T14:05:00Z") })).toBe(
      "1 of 2 left; next frees 9 Dec, 14:05",
    );
    expect(quotaLabel({ left: 0, freesAt: at("2026-07-09T14:05:00Z") })).toBe(
      "0 of 2 left; next frees 9 Jul, 15:05",
    );
  });
});

describe("[P3-08] UK send times", () => {
  it("stores a winter time as the same UTC digits and a summer time an hour earlier", () => {
    expect(parseUkSendTime("2026-12-09", "14:05")).toEqual({
      ok: true,
      at: at("2026-12-09T14:05:00Z"),
    });
    expect(parseUkSendTime("2026-07-09", "14:05")).toEqual({
      ok: true,
      at: at("2026-07-09T13:05:00Z"),
    });
  });

  it("refuses 01:30 on the March change day (it doesn't exist) with a message", () => {
    const r = parseUkSendTime("2026-03-29", "01:30");
    expect(r).toEqual({
      ok: false,
      message: ANNOUNCEMENT_MESSAGES.missingHour("2026-03-29", "01:30"),
    });
    if (!r.ok)
      expect(r.message).toBe(
        "01:30 doesn't exist on 29 Mar 2026: the clocks go forward an hour. Pick another time.",
      );
    // Either side of the gap is fine: 00:59 GMT and 02:00 BST (both 01:00 UTC apart by a minute).
    expect(parseUkSendTime("2026-03-29", "00:59")).toEqual({
      ok: true,
      at: at("2026-03-29T00:59:00Z"),
    });
    expect(parseUkSendTime("2026-03-29", "02:00")).toEqual({
      ok: true,
      at: at("2026-03-29T01:00:00Z"),
    });
  });

  it("takes the first 01:30 on the October change day (BST)", () => {
    expect(parseUkSendTime("2026-10-25", "01:30")).toEqual({
      ok: true,
      at: at("2026-10-25T00:30:00Z"),
    });
    expect(parseUkSendTime("2026-10-25", "02:00")).toEqual({
      ok: true,
      at: at("2026-10-25T02:00:00Z"),
    });
  });

  it("handles 23:59 and 00:00 either side of midnight", () => {
    expect(parseUkSendTime("2026-12-31", "23:59")).toEqual({
      ok: true,
      at: at("2026-12-31T23:59:00Z"),
    });
    expect(parseUkSendTime("2027-01-01", "00:00")).toEqual({
      ok: true,
      at: at("2027-01-01T00:00:00Z"),
    });
    expect(parseUkSendTime("2026-06-30", "23:59")).toEqual({
      ok: true,
      at: at("2026-06-30T22:59:00Z"),
    });
  });

  it("[P3-14] takes every hour pattern: 0x, 1x and 20–23 (winter: the same UTC digits)", () => {
    for (const t of ["00:00", "09:05", "19:45", "20:30", "23:59"])
      expect(parseUkSendTime("2026-12-09", t), t).toEqual({
        ok: true,
        at: new Date(`2026-12-09T${t}:00Z`),
      });
  });

  it("refuses malformed or impossible dates and times", () => {
    for (const [d, t] of [
      ["2026-02-30", "10:00"],
      ["2026-13-01", "10:00"],
      ["2026-12-09", "24:00"],
      ["2026-12-09", "9:00"],
      ["09/12/2026", "10:00"],
      ["2026-12-09", "10:60"],
      // P3-14 step G: the whole string must match (no extra characters either end, no short fields).
      ["x2026-12-09", "10:00"],
      ["2026-12-09x", "10:00"],
      ["202-12-09", "10:00"],
      ["2026-1-09", "10:00"],
      ["2026-12-9", "10:00"],
      ["2026-12-09", " 10:00"],
      ["2026-12-09", "10:00x"],
      ["2026-12-09", "10:5"],
      ["2026-12-09", "1a:00"],
      ["2026-12-09", "30:00"],
    ] as const) {
      expect(parseUkSendTime(d, t), `${d} ${t}`).toEqual({
        ok: false,
        message: ANNOUNCEMENT_MESSAGES.badTime,
      });
    }
  });

  it("refuses a time already past (the current minute included) and more than 30 days ahead", () => {
    const now = at("2026-12-06T10:30:20Z");
    expect(checkSendTime(at("2026-12-06T10:30:00Z"), now)).toEqual({
      ok: false,
      message: ANNOUNCEMENT_MESSAGES.past,
    });
    expect(checkSendTime(at("2026-12-06T10:31:00Z"), now).ok).toBe(true);
    expect(checkSendTime(new Date(now.getTime() + 30 * 86_400_000), now).ok).toBe(true);
    expect(checkSendTime(new Date(now.getTime() + 30 * 86_400_000 + 1), now)).toEqual({
      ok: false,
      message: ANNOUNCEMENT_MESSAGES.tooFar,
    });
  });
});

describe("[P3-08] an offer's notification: the owner's messages", () => {
  const sendAt = at("2026-12-09T14:05:00Z");

  it("says published, not notified, and when a slot frees (UK time)", () => {
    expect(OFFER_NOTICE_MESSAGES.notNotified(sendAt)).toBe(
      "Published, not notified: you've used both notices for this week. The next one frees on 9 Dec, 14:05; you can link this offer in an announcement then.",
    );
    expect(OFFER_NOTICE_MESSAGES.notNotified(null)).toBe(
      "Published, not notified: you've used both notices for this week.",
    );
    expect(OFFER_NOTICE_MESSAGES.movedNotNotified(sendAt)).toBe(
      "Saved. Members won't be told: both notices are used in the week of the new start (the next one frees on 9 Dec, 14:05).",
    );
  });

  it("shows nothing when the owner didn't ask, and each state of the notice when they did", () => {
    const notice = { status: "scheduled" as const, sendAt, sentAt: null, recipientCount: 0 };
    const before = new Date(sendAt.getTime() - 1);
    expect(offerNoticeLine(false, notice, before)).toBeNull();
    expect(offerNoticeLine(true, null, before)).toMatch(
      /weren't told: both of this week's notices/,
    );
    expect(offerNoticeLine(true, notice, before)).toBe(
      "Members who said yes to your offers will be told when it starts (9 Dec, 14:05).",
    );
    // Started, and the job hasn't picked it up yet: as the toast says.
    expect(offerNoticeLine(true, notice, sendAt)).toBe(
      "Members who said yes to your offers are being told now.",
    );
    expect(offerNoticeLine(true, { ...notice, status: "sending" }, sendAt)).toBe(
      "Telling members now.",
    );
    const sent = { ...notice, status: "sent" as const, sentAt: sendAt };
    expect(offerNoticeLine(true, { ...sent, recipientCount: 5 }, sendAt)).toBe(
      "Told 5 members on 9 Dec, 14:05.",
    );
    expect(offerNoticeLine(true, { ...sent, recipientCount: 1200 }, sendAt)).toBe(
      "Told 1,200 members on 9 Dec, 14:05.",
    );
    expect(offerNoticeLine(true, { ...notice, status: "not_sent" }, sendAt)).toMatch(
      /wasn't running/,
    );
  });

  it("0 to 4 members read alike, so a small shop can't tell who said yes; no count (18+, a group) gives nothing away", () => {
    const sent = { status: "sent" as const, sendAt, sentAt: sendAt };
    for (const recipientCount of [0, 1, 2, 3, 4])
      expect(offerNoticeLine(true, { ...sent, recipientCount }, sendAt)).toBe(
        'Sent on 9 Dec, 14:05 to the members who said yes to your offers, fewer than 5 so far. More hear from you once they tap "Get offers" on your shop\'s page.',
      );
    expect(offerNoticeLine(true, { ...sent, recipientCount: null }, sendAt)).toBe(
      "Members were told on 9 Dec, 14:05.",
    );
  });

  it("the toast says who is told and when phones ring, on the shop's clock", () => {
    const day = at("2026-12-09T12:00:00Z");
    const night = at("2026-12-09T22:00:00Z");
    const now = (sendAt: Date) => ({ sendAt, group: false, endsAt: at("2026-12-16T12:00:00Z") });
    expect(offerNoticeToast("Published.", null, day)).toBe("Published. Your members weren't told.");
    expect(offerNoticeToast("Saved.", null, day)).toBe("Saved.");
    expect(offerNoticeToast("Published.", now(day), day)).toBe(
      "Published. Members who said yes to your offers are being told now.",
    );
    expect(offerNoticeToast("Published.", now(night), night)).toBe(
      "Published. Members who said yes to your offers get it in their inbox now, and phones ring at 08:00.",
    );
    // 22:00 in the UK is 03:30 in India; noon there is 17:30, no quiet hours.
    expect(offerNoticeToast("Published.", now(night), night, "IN")).toContain("ring at 08:00");
    expect(offerNoticeToast("Published.", now(day), day, "IN")).toContain("are being told now");
    expect(offerNoticeToast("Published.", now(night), day)).toBe(
      "Published. Members who said yes to your offers will be told when it starts (9 Dec, 22:00). Phones ring at 08:00.",
    );
    expect(
      offerNoticeToast("Saved.", { ...now(day), group: true }, at("2026-12-09T08:00:00Z")),
    ).toBe(
      "Saved. Members in that group who said yes to your offers will be told when it starts (9 Dec, 12:00).",
    );
  });

  it("a Daily Drop published at night: its push would be dropped, so no phone is promised", () => {
    const night = at("2026-12-09T22:00:00Z");
    const drop = { sendAt: night, group: false, endsAt: at("2026-12-10T00:00:00Z") };
    expect(offerNoticeToast("Published.", drop, night)).toBe(
      "Published. Members who said yes to your offers get it in their inbox now. Phones stay quiet at night, and this ends before 08:00.",
    );
    // By day it rings at once.
    const noon = at("2026-12-09T12:00:00Z");
    expect(offerNoticeToast("Published.", { ...drop, sendAt: noon }, noon)).toMatch(/told now\.$/);
  });

  it("[P3-06] a private offer's words are the rule, never what happened", () => {
    expect(privateOfferReach(at("2026-12-09T12:00:00Z"))).toBe(
      "Members who said yes to your offers get it in their inbox now, at most 2 a week each.",
    );
    expect(privateOfferReach(at("2026-12-09T19:30:00Z"), "IN")).toBe(
      "Members who said yes to your offers get it in their inbox now, at most 2 a week each. Phones ring at 08:00.",
    );
  });

  it("[P5-06] M1: an 18+ offer's sent notice names no member count", () => {
    const notice = { status: "sent" as const, sendAt, sentAt: sendAt, recipientCount: null };
    expect(offerNoticeLine(true, notice, sendAt)).toBe("Members were told on 9 Dec, 14:05.");
  });

  it("shows the UK wall time across the October change (BST → GMT)", () => {
    const notice = {
      status: "scheduled" as const,
      sendAt: at("2026-10-25T00:30:00Z"),
      sentAt: null,
      recipientCount: 0,
    };
    const now = at("2026-10-24T12:00:00Z");
    expect(offerNoticeLine(true, notice, now)).toContain("25 Oct, 01:30");
    expect(offerNoticeLine(true, { ...notice, sendAt: at("2026-10-25T01:30:00Z") }, now)).toContain(
      "25 Oct, 01:30",
    );
  });
});

describe("[P3-14] the quota line names who used each slot (human, 8 Dec: staff offer notices)", () => {
  const now = at("2026-12-08T12:00:00Z");
  it("[P3-14] lists the slots that count now, oldest first, with who, what and when", () => {
    expect(
      quotaUsedByLabel(
        [
          { countsAt: at("2026-12-09T17:00:00Z"), kind: "happy_hour", who: null },
          { countsAt: at("2026-12-07T14:05:00Z"), kind: "offer", who: "Sam Patel" },
        ],
        now,
      ),
    ).toBe("Used: Sam Patel (offer), 7 Dec, 14:05 · Happy hour (automatic), 9 Dec, 17:00");
  });

  it("[P3-14] an announcement, a former team member, and a slot from before names were kept", () => {
    expect(
      quotaUsedByLabel(
        [
          { countsAt: at("2026-12-05T09:00:00Z"), kind: "announcement", who: "Aisha Khan" },
          { countsAt: at("2026-12-06T09:00:00Z"), kind: "offer", who: "A former team member" },
          { countsAt: at("2026-12-07T09:00:00Z"), kind: "offer", who: null },
          // A name is shown as stored, never re-cased.
          { countsAt: at("2026-12-07T10:00:00Z"), kind: "offer", who: "de Silva" },
        ],
        now,
      ),
    ).toBe(
      "Used: Aisha Khan (announcement), 5 Dec, 09:00 · A former team member (offer), 6 Dec, 09:00 · Offer, 7 Dec, 09:00 · de Silva (offer), 7 Dec, 10:00",
    );
  });

  it("[P3-14] a named happy-hour slot says so, like the other kinds", () => {
    expect(
      quotaUsedByLabel(
        [{ countsAt: at("2026-12-08T09:00:00Z"), kind: "happy_hour", who: "Sam Patel" }],
        now,
      ),
    ).toBe("Used: Sam Patel (happy hour), 8 Dec, 09:00");
  });

  it("[P3-14] slots outside the rolling week either side of now don't show; none → null", () => {
    expect(
      quotaUsedByLabel(
        [
          { countsAt: new Date(now.getTime() - WEEK), kind: "offer", who: "Sam Patel" },
          { countsAt: new Date(now.getTime() + WEEK + 1), kind: "offer", who: "Sam Patel" },
        ],
        now,
      ),
    ).toBeNull();
    expect(quotaUsedByLabel([], now)).toBeNull();
  });
});

describe("[DI-03] send times on the shop's own clock", () => {
  it.each([
    ["PK", "2026-12-23T05:00:00Z"],
    ["IN", "2026-12-23T04:30:00Z"],
    ["SA", "2026-12-23T07:00:00Z"],
    ["GB", "2026-12-23T10:00:00Z"],
  ])("10:00 at a %s shop is %s", (country, utc) => {
    expect(parseSendTime("2026-12-23", "10:00", country)).toEqual({ ok: true, at: at(utc) });
  });

  it("the hour the UK skips in March exists in Riyadh; a date that isn't one is still refused", () => {
    expect(parseSendTime("2026-03-29", "01:30", "SA")).toEqual({
      ok: true,
      at: at("2026-03-28T22:30:00Z"),
    });
    expect(parseSendTime("2026-02-30", "10:00", "SA")).toEqual({
      ok: false,
      message: ANNOUNCEMENT_MESSAGES.badTime,
    });
  });

  it("says days, times and years on that clock", () => {
    const newYear = at("2026-12-31T21:30:00Z"); // 00:30 on 1 Jan in Riyadh
    expect(formatDayTime(newYear, undefined, "SA")).toBe("1 Jan, 00:30");
    expect(formatDayTime(newYear, at("2026-12-30T12:00:00Z"), "SA")).toBe("1 Jan 2027, 00:30");
    expect(formatDayTime(newYear)).toBe("31 Dec, 21:30");
    expect(quotaLabel({ left: 1, freesAt: at("2026-12-23T05:00:00Z") }, "PK")).toBe(
      "1 of 2 left; next frees 23 Dec, 10:00",
    );
    expect(ANNOUNCEMENT_MESSAGES.capReached(at("2026-12-23T04:30:00Z"), "IN")).toContain(
      "23 Dec, 10:00",
    );
  });
});

describe("[DI-03] an offer's notification on the shop's own clock", () => {
  const sendAt = at("2026-12-29T20:30:00Z");
  const notice = { status: "scheduled" as const, sendAt, sentAt: null, recipientCount: 5 };
  const before = at("2026-12-29T12:00:00Z");
  it("the editor's line and the full-cap messages name the shop's time", () => {
    expect(offerNoticeLine(true, notice, before, "SA")).toContain("(29 Dec, 23:30)");
    expect(offerNoticeLine(true, { ...notice, status: "sent", sentAt: sendAt }, sendAt, "IN")).toBe(
      "Told 5 members on 30 Dec, 02:00.",
    );
    expect(
      offerNoticeLine(
        true,
        { ...notice, status: "sent", sentAt: sendAt, recipientCount: null },
        sendAt,
        "PK",
      ),
    ).toBe("Members were told on 30 Dec, 01:30.");
    expect(OFFER_NOTICE_MESSAGES.notNotified(sendAt, "IN")).toContain("30 Dec, 02:00;");
    expect(OFFER_NOTICE_MESSAGES.movedNotNotified(sendAt, "SA")).toContain("29 Dec, 23:30)");
    expect(OFFER_NOTICE_MESSAGES.notNotified(sendAt)).toContain("29 Dec, 20:30;");
  });
});
