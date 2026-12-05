import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MARKETING_CATEGORIES } from "@/lib/notification-preferences";
import {
  defineNotificationType,
  MARKETING_TYPES,
  NOTIFICATION_TYPES,
  TEAM_PUSH_SETTINGS,
} from "./types";

describe("[P1-10] notification types", () => {
  it("every P1 type is transactional and in-app only (no email outside the budget list)", () => {
    for (const [name, def] of Object.entries(NOTIFICATION_TYPES)) {
      // The types with email (P2-11 plan_reminder, P2-12 shop_status_changed) are checked below.
      if (name === "plan_reminder" || name === "shop_status_changed") continue;
      if ((MARKETING_TYPES as readonly string[]).includes(name)) continue;
      expect({ name, category: def.category, email: def.email }).toEqual({
        name,
        category: "transactional",
        email: null,
      });
    }
  });

  it("[P2-12] the shop status notice emails the owners; the closure notice to members is in-app only", () => {
    expect(NOTIFICATION_TYPES.shop_status_changed.email).toEqual({
      template: "shop-status-changed",
      audience: "shop_owners",
    });
    expect(NOTIFICATION_TYPES.shop_closing.email).toBeNull();
  });

  it("[P2-11] refuses an email that is not a registry template, or an unknown audience", () => {
    expect(() =>
      defineNotificationType({
        category: "transactional",
        // @ts-expect-error -- not a registry template: refused by the type and at runtime
        email: { template: "points-credited", audience: "shop_owners" },
        payload: z.object({}),
      }),
    ).toThrow(/email budget/);
    expect(() =>
      defineNotificationType({
        category: "transactional",
        // @ts-expect-error -- not an audience the email job can check
        email: { template: "plan-reminder", audience: "anyone" },
        payload: z.object({}),
      }),
    ).toThrow(/audience/);
  });

  it("[P2-11] plan reminders email the shop's owners with the plan-reminder template", () => {
    expect(NOTIFICATION_TYPES.plan_reminder.email).toEqual({
      template: "plan-reminder",
      audience: "shop_owners",
    });
    const ok = {
      shopId: "0190a8f0-0000-7000-8000-000000000001",
      expiresOn: "2026-12-16",
      daysBefore: 7,
    };
    expect(NOTIFICATION_TYPES.plan_reminder.payload.safeParse(ok).success).toBe(true);
    expect(
      NOTIFICATION_TYPES.plan_reminder.payload.safeParse({ ...ok, daysBefore: 3 }).success,
    ).toBe(false);
  });

  it("[P3-06] marketing types are exactly MARKETING_TYPES, and none can have an email", () => {
    const marketing = Object.entries(NOTIFICATION_TYPES).filter(
      ([, d]) => d.category === "marketing",
    );
    expect(marketing.map(([name]) => name).sort()).toEqual([...MARKETING_TYPES].sort());
    expect(marketing.every(([, d]) => d.email === null)).toBe(true);
    expect(() =>
      defineNotificationType({
        category: "marketing",
        marketingCategory: "offers",
        email: { template: "plan-reminder", audience: "shop_owners" },
        payload: z.object({}),
      }),
    ).toThrow(/never emailed/);
  });

  it("payloads are strict: names, emails or amounts are refused", () => {
    const schema = NOTIFICATION_TYPES.loyalty_change_notice.payload;
    const ok = {
      shopId: "0190a8f0-0000-7000-8000-000000000001",
      version: 2,
      rewardsFrom: "2026-12-09T10:00:00.000Z",
    };
    expect(schema.safeParse(ok).success).toBe(true);
    expect(schema.safeParse({ ...ok, shopName: "Moz Café" }).success).toBe(false);
    expect(schema.safeParse({ ...ok, email: "a@b.co" }).success).toBe(false);
  });

  it("[P3-07] the class table: every type is transactional or marketing; marketing names its category, team notices their switch", () => {
    for (const [name, def] of Object.entries(NOTIFICATION_TYPES)) {
      expect(["transactional", "marketing"], name).toContain(def.category);
      if (def.category === "marketing") {
        expect(MARKETING_CATEGORIES, name).toContain(def.marketingCategory);
        expect(def.email, name).toBeNull();
        expect(def.teamPush, name).toBeNull();
      } else {
        expect(def.marketingCategory, name).toBeNull();
      }
      if (def.teamPush !== null) expect(TEAM_PUSH_SETTINGS, name).toContain(def.teamPush);
    }
    expect(NOTIFICATION_TYPES.private_offer.marketingCategory).toBe("offers");
    expect(NOTIFICATION_TYPES.offer_reminder.marketingCategory).toBe("reminders");
    // P3-07 step B: birthday and win-back offers are "rewards" (DECISIONS 4 Dec "P3 brief review" (5)).
    expect(NOTIFICATION_TYPES.birthday_offer.marketingCategory).toBe("rewards");
    expect(NOTIFICATION_TYPES.winback_offer.marketingCategory).toBe("rewards");
  });

  it("[P3-07] an unclassed or misclassed kind is refused when it is defined", () => {
    const payload = z.object({});
    expect(() =>
      // @ts-expect-error -- not a class
      defineNotificationType({ category: "promotional", payload }),
    ).toThrow(/neither transactional nor marketing/);
    expect(() => defineNotificationType({ category: "marketing", payload })).toThrow(
      /names its category/,
    );
    expect(() =>
      defineNotificationType({ category: "transactional", marketingCategory: "offers", payload }),
    ).toThrow(/names its category/);
    expect(() =>
      // @ts-expect-error -- not a category
      defineNotificationType({ category: "marketing", marketingCategory: "news", payload }),
    ).toThrow(/unknown/);
    expect(() =>
      defineNotificationType({
        category: "marketing",
        marketingCategory: "offers",
        teamPush: "notify_requests",
        payload,
      }),
    ).toThrow(/team push/);
  });
});
