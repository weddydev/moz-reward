import { describe, expect, it } from "vitest";
import {
  BUDGET_CLASS,
  budgetDecision,
  EMAIL_BUDGET_KINDS,
  nextLondonDayStart,
  resendLast,
  shedThresholds,
  WEEKLY_DAILY_PACE,
} from "./budget";

const CAP = 400;
const NOW = new Date("2026-12-02T10:00:00Z");
const decide = (kind: (typeof EMAIL_BUDGET_KINDS)[number], sentToday: number, weeklyToday = 0) =>
  budgetDecision(kind, { sentToday, weeklyToday, cap: CAP, now: NOW }).action;

describe("[P5-14] Resend's own day (password links have no other way out)", () => {
  const last = (kind: (typeof EMAIL_BUDGET_KINDS)[number], resendToday: number, resendCap = 100) =>
    resendLast(kind, { resendToday, resendCap });

  it("weekly and reminder mail goes through Brevo first from 70 %, everything else once the share is used", () => {
    for (const kind of EMAIL_BUDGET_KINDS) {
      const early = kind === "weekly_owner_email" || kind === "plan_reminder";
      expect(last(kind, 69), kind).toBe(false);
      expect(last(kind, 70), kind).toBe(early);
      expect(last(kind, 99), kind).toBe(early);
      expect(last(kind, 100), kind).toBe(true);
    }
  });

  it("a small share (staging at launch, T-27) works the same way", () => {
    expect([last("plan_reminder", 6, 10), last("plan_reminder", 7, 10)]).toEqual([false, true]);
    expect([last("sign_in_link", 9, 10), last("sign_in_link", 10, 10)]).toEqual([false, true]);
  });
});

describe("[P2-11] email budget: shed order and thresholds (ARCHITECTURE §10, DECISIONS 2 Dec)", () => {
  it("thresholds are 70 / 80 / 90 % of the combined cap (280 / 320 / 360 at 400)", () => {
    expect(shedThresholds(CAP)).toEqual({ weekly: 280, reminder: 320, deferrable: 360 });
    // The caps staging and production run with until launch (infra/deploy, T-27).
    expect(shedThresholds(300)).toEqual({ weekly: 210, reminder: 240, deferrable: 270 });
    expect(shedThresholds(100)).toEqual({ weekly: 70, reminder: 80, deferrable: 90 });
  });

  it("[P3-12] weekly owner email: sent at 279; from 280 not sent today but deferred (the brief), never sent", () => {
    expect(decide("weekly_owner_email", 279)).toBe("send");
    expect(decide("weekly_owner_email", 280)).toBe("defer");
    expect(decide("weekly_owner_email", 5_000)).toBe("defer");
  });

  it("weekly owner email is paced: past 150 of its own today it waits for the next day", () => {
    expect(decide("weekly_owner_email", 200, WEEKLY_DAILY_PACE - 1)).toBe("send");
    expect(decide("weekly_owner_email", 200, WEEKLY_DAILY_PACE)).toBe("defer");
    expect(decide("weekly_owner_email", 280, WEEKLY_DAILY_PACE)).toBe("defer");
  });

  it("[P3-12] a deferred weekly mail waits until 09:00 UK the next day, not midnight", () => {
    for (const [sentToday, weeklyToday] of [
      [280, 0],
      [0, WEEKLY_DAILY_PACE],
    ] as const) {
      expect(
        budgetDecision("weekly_owner_email", { sentToday, weeklyToday, cap: CAP, now: NOW }),
      ).toEqual({ action: "defer", until: new Date("2026-12-03T09:00:00Z") });
    }
  });

  it("plan reminders: sent at 319, dropped from 320", () => {
    expect(decide("plan_reminder", 280)).toBe("send");
    expect(decide("plan_reminder", 319)).toBe("send");
    expect(decide("plan_reminder", 320)).toBe("drop");
  });

  it.each(["staff_invite", "shop_account", "data_request", "application_received"] as const)(
    "%s: sent at 359, deferred (never dropped) from 360 and past the cap",
    (kind) => {
      expect(decide(kind, 320)).toBe("send");
      expect(decide(kind, 359)).toBe("send");
      expect(decide(kind, 360)).toBe("defer");
      expect(decide(kind, 5_000)).toBe("defer");
    },
  );

  it.each(["sign_in_link", "security_notice", "ops_alert"] as const)(
    "%s is never dropped or delayed: sent past 70 % and past the cap",
    (kind) => {
      for (const n of [0, 280, 360, 399, 400, 10_000]) expect(decide(kind, n)).toBe("send");
    },
  );

  it("a deferral waits until 00:00 UK the next day", () => {
    const d = budgetDecision("data_request", {
      sentToday: 360,
      weeklyToday: 0,
      cap: CAP,
      now: NOW,
    });
    expect(d).toEqual({ action: "defer", until: new Date("2026-12-03T00:00:00Z") });
  });

  it("every budget kind has a class; the class order is the shed order", () => {
    for (const kind of EMAIL_BUDGET_KINDS) expect(BUDGET_CLASS[kind]).toBeDefined();
    const t = shedThresholds(CAP);
    expect(t.weekly).toBeLessThan(t.reminder);
    expect(t.reminder).toBeLessThan(t.deferrable);
    expect(t.deferrable).toBeLessThan(CAP);
  });
});

describe("[P2-11] the UK day boundary the counter and deferrals use", () => {
  it("winter: next 00:00 UK is 00:00 UTC", () => {
    expect(nextLondonDayStart(new Date("2026-12-02T23:59:59Z"))).toEqual(
      new Date("2026-12-03T00:00:00Z"),
    );
  });
  it("summer: next 00:00 UK is 23:00 UTC the day before", () => {
    expect(nextLondonDayStart(new Date("2026-07-01T12:00:00Z"))).toEqual(
      new Date("2026-07-01T23:00:00Z"),
    );
  });
  it("across the clock changes (29 Mar 2026: 23 h day; 25 Oct 2026: 25 h day)", () => {
    expect(nextLondonDayStart(new Date("2026-03-29T12:00:00Z"))).toEqual(
      new Date("2026-03-29T23:00:00Z"),
    );
    expect(nextLondonDayStart(new Date("2026-10-25T12:00:00Z"))).toEqual(
      new Date("2026-10-26T00:00:00Z"),
    );
  });
});
