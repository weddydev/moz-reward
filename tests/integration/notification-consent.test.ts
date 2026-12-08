import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { type ConsentFacts, mayNotify } from "@/lib/notification-consent";
import {
  MARKETING_CATEGORIES,
  type MarketingCategory,
  NOTIFICATION_CATEGORY_CONSENT_VERSION,
} from "@/lib/notification-preferences";
import { mintCustomerScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  customerProfiles,
  notificationCategoryConsents,
  notificationPreferences,
  notifications,
  outbox,
  shops,
  users,
} from "@/server/db/schema";
import { notifyMarketing } from "@/server/notifications/marketing";
import {
  MARKETING_TYPES,
  NOTIFICATION_TYPES,
  type MarketingType,
  type NotificationPayload,
  type TeamPushSetting,
} from "@/server/notifications/types";
import { transaction, withScope } from "@/server/repos/_base";
import { readDsarData } from "@/server/repos/dsar";
import { transactionalPushRecipients } from "@/server/repos/marketing";
import { readOwnCategoryPreferences } from "@/server/repos/notification-preferences";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-07 step A: the one consent predicate in the database (security design MUST 9) agrees with `mayNotify` over the
 * whole matrix; category changes are consent records (MUST 15) in the DSAR export; marketing never writes an email
 * outbox row (class table, one test per category).
 */
const SYSTEM = systemScope("notification consent tests");
const payloadFor = <T extends MarketingType>(type: T, shopId: string): NotificationPayload<T> =>
  (type === "announcement"
    ? { shopId, announcementId: newId(), title: "News", body: "Open late on Friday." }
    : type === "happy_hour_started"
      ? {
          shopId,
          noticeId: newId(),
          percent: 200,
          until: "17:00",
          endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        }
      : type === "monthly_recap"
        ? { shopId, month: "2026-11" }
        : type !== "offer_reminder"
          ? { shopId, offerId: newId() }
          : {
              shopId,
              offerId: newId(),
              endsAt: new Date(Date.now() + 86_400_000).toISOString(),
            }) as NotificationPayload<T>;

/** Turns a category off for a user as the customer would: preference and consent record together. */
async function categoryOff(userId: string, category: MarketingCategory): Promise<void> {
  await setNotificationCategory(mintCustomerScope({ userId }), { category, enabled: false });
}

type Member = {
  userId: string;
  facts: Omit<ConsentFacts, "kind" | "channel" | "recipient" | "teamSettingOn">;
};

/** One member per combination of opt-in × mute × category × left × erased at `shopId`. */
async function matrixMembers(
  shopId: string,
  category: MarketingCategory,
  planAllowsMarketing: boolean,
) {
  const members: Member[] = [];
  for (const optedIn of [true, false, null])
    for (const muted of [false, true])
      for (const categoryOn of [true, false])
        for (const left of [false, true])
          for (const erased of [false, true]) {
            const user = await makeUser();
            await makeCustomerProfile(user.id);
            await makeMembership(user.id, shopId, {
              marketingOptIn: optedIn,
              muted,
              leftAt: left ? new Date() : null,
            });
            if (!categoryOn) await categoryOff(user.id, category);
            if (erased)
              await db()
                .update(customerProfiles)
                .set({ erasedAt: new Date() })
                .where(eq(customerProfiles.userId, user.id));
            members.push({
              userId: user.id,
              facts: {
                optedIn,
                muted,
                categoryOn,
                left,
                erased,
                blocked: false,
                planAllowsMarketing,
              },
            });
          }
  return members;
}

describe("[P3-07] the consent predicate agrees with mayNotify (MUST 9, C-140)", () => {
  it("marketing inbox rows: class × opt-in × mute × category × plan state × left × erased", async () => {
    for (const status of ["active", "restricted"] as const) {
      const shop = await makeShop({ status: "active" });
      const members = await matrixMembers(shop.id, "offers", status === "active");
      if (status !== "active")
        await db().update(shops).set({ status }).where(eq(shops.id, shop.id));
      await transaction(SYSTEM, (tx) =>
        notifyMarketing(
          SYSTEM,
          tx,
          members.map((m) => m.userId),
          {
            type: "private_offer",
            shopId: shop.id,
            payload: payloadFor("private_offer", shop.id),
            adultsOnly: false,
          },
          new Date(),
        ),
      );
      const got = new Set(
        (
          await db()
            .select({ userId: notifications.userId })
            .from(notifications)
            .where(eq(notifications.shopId, shop.id))
        ).map((r) => r.userId),
      );
      for (const m of members) {
        const facts: ConsentFacts = {
          ...m.facts,
          kind: "marketing",
          channel: "inbox",
          recipient: "member",
          teamSettingOn: true,
        };
        expect(got.has(m.userId), `${status} ${JSON.stringify(m.facts)}`).toBe(mayNotify(facts));
      }
      // Sanity: the matrix has exactly one receiving combination on an active shop, none on a restricted one.
      expect(got.size).toBe(status === "active" ? 1 : 0);
    }
  });

  it("[P3-14] a blocked account (users.blocked_at) gets no marketing; its transactional push still goes (P3-D close L6)", async () => {
    const shop = await makeShop({ status: "active" });
    const [blocked, open] = [await makeUser(), await makeUser()];
    for (const u of [blocked, open]) {
      await makeCustomerProfile(u.id);
      await makeMembership(u.id, shop.id, { marketingOptIn: true, muted: false });
    }
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    await transaction(SYSTEM, (tx) =>
      notifyMarketing(
        SYSTEM,
        tx,
        [blocked.id, open.id],
        {
          type: "private_offer",
          shopId: shop.id,
          payload: payloadFor("private_offer", shop.id),
          adultsOnly: false,
        },
        new Date(),
      ),
    );
    const got = await db()
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(eq(notifications.shopId, shop.id));
    expect(got.map((r) => r.userId)).toEqual([open.id]);
    const facts: ConsentFacts = {
      kind: "marketing",
      channel: "inbox",
      recipient: "member",
      optedIn: true,
      muted: false,
      left: false,
      erased: false,
      blocked: true,
      categoryOn: true,
      planAllowsMarketing: true,
      teamSettingOn: true,
    };
    expect(mayNotify(facts)).toBe(false);
    const push = await transaction(SYSTEM, (tx) =>
      transactionalPushRecipients(SYSTEM, tx, {
        userIds: [blocked.id],
        shopId: shop.id,
        teamPush: null,
      }),
    );
    expect(push).toEqual([blocked.id]);
    expect(mayNotify({ ...facts, kind: "transactional", channel: "push" })).toBe(true);
  });

  it("transactional push: a customer notice skips a muted shop; a team notice follows the shop's switch (C-126); erased gets none", async () => {
    const shop = await makeShop({ status: "active" });
    const rows: { userId: string; muted: boolean; erased: boolean }[] = [];
    for (const muted of [false, true])
      for (const erased of [false, true]) {
        const user = await makeUser();
        await makeCustomerProfile(user.id);
        await makeMembership(user.id, shop.id, { marketingOptIn: false, muted });
        if (erased)
          await db()
            .update(customerProfiles)
            .set({ erasedAt: new Date() })
            .where(eq(customerProfiles.userId, user.id));
        rows.push({ userId: user.id, muted, erased });
      }
    const ids = rows.map((r) => r.userId);
    const customer = await transaction(SYSTEM, (tx) =>
      transactionalPushRecipients(SYSTEM, tx, { userIds: ids, shopId: shop.id, teamPush: null }),
    );
    for (const r of rows) {
      const facts: ConsentFacts = {
        kind: "transactional",
        channel: "push",
        recipient: "member",
        optedIn: false,
        muted: r.muted,
        left: false,
        erased: r.erased,
        blocked: false,
        categoryOn: true,
        planAllowsMarketing: true,
        teamSettingOn: true,
      };
      expect(customer.includes(r.userId), JSON.stringify(r)).toBe(mayNotify(facts));
    }

    // Team notices: each switch off stops only its own notices' push.
    const team = rows.filter((r) => !r.erased).map((r) => r.userId);
    const settings: Record<TeamPushSetting, keyof typeof shops.$inferInsert> = {
      notify_requests: "notifyRequests",
      notify_owner_approvals: "notifyOwnerApprovals",
      notify_feedback: "notifyFeedback",
    };
    for (const [setting, column] of Object.entries(settings) as [TeamPushSetting, string][]) {
      for (const on of [true, false]) {
        await db()
          .update(shops)
          .set({
            notifyRequests: true,
            notifyOwnerApprovals: true,
            notifyFeedback: true,
            [column]: on,
          })
          .where(eq(shops.id, shop.id));
        const got = await transaction(SYSTEM, (tx) =>
          transactionalPushRecipients(SYSTEM, tx, {
            userIds: team,
            shopId: shop.id,
            teamPush: setting,
          }),
        );
        // A team notice ignores the member mute (staff get their shop's notices whatever their own membership says).
        expect(got.length, `${setting}=${String(on)}`).toBe(on ? team.length : 0);
      }
    }
    // The class table names the switch for each team notice.
    expect(NOTIFICATION_TYPES.request_reminder.teamPush).toBe("notify_requests");
    expect(NOTIFICATION_TYPES.request_awaiting_owner.teamPush).toBe("notify_owner_approvals");
    expect(NOTIFICATION_TYPES.feedback_alert.teamPush).toBe("notify_feedback");
  });

  it.each(MARKETING_CATEGORIES)(
    "category %s off → no marketing inbox row of that category; others still arrive",
    async (category) => {
      const shop = await makeShop({ status: "active" });
      const user = await makeUser();
      await makeCustomerProfile(user.id);
      await makeMembership(user.id, shop.id, { marketingOptIn: true });
      await categoryOff(user.id, category);
      for (const type of MARKETING_TYPES) {
        const sent = await transaction(SYSTEM, (tx) =>
          notifyMarketing(
            SYSTEM,
            tx,
            [user.id],
            { type, shopId: shop.id, payload: payloadFor(type, shop.id), adultsOnly: false },
            new Date(),
          ),
        );
        expect(sent, type).toBe(NOTIFICATION_TYPES[type].marketingCategory === category ? 0 : 1);
      }
    },
  );
});

describe("[P3-07] marketing never reaches the email channel (class table)", () => {
  it.each(MARKETING_TYPES)("%s writes an inbox row and no email outbox row", async (type) => {
    expect(NOTIFICATION_TYPES[type].email).toBeNull();
    const shop = await makeShop({ status: "active" });
    const user = await makeUser();
    await makeMembership(user.id, shop.id, { marketingOptIn: true });
    const before = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(eq(outbox.queue, "email"));
    const sent = await transaction(SYSTEM, (tx) =>
      notifyMarketing(
        SYSTEM,
        tx,
        [user.id],
        { type, shopId: shop.id, payload: payloadFor(type, shop.id), adultsOnly: false },
        new Date(),
      ),
    );
    expect(sent).toBe(1);
    const after = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(eq(outbox.queue, "email"));
    expect(after.length).toBe(before.length);
    const [notice] = await db()
      .select({ category: notifications.category })
      .from(notifications)
      .where(and(eq(notifications.userId, user.id), eq(notifications.type, type)));
    expect(notice).toEqual({ category: "marketing" });
  });
});

describe("[P3-07] category changes are consent records (MUST 15)", () => {
  it("a change writes the preference and its record (who, when, wording version); the DSAR export shows it", async () => {
    const user = await makeUser();
    const scope = mintCustomerScope({ userId: user.id });
    expect(await readOwnCategoryPreferences(scope)).toEqual({
      offers: true,
      rewards: true,
      reminders: true,
    });
    expect(
      await setNotificationCategory(scope, { category: "rewards", enabled: false }),
    ).toMatchObject({
      changed: true,
      preferences: { offers: true, rewards: false, reminders: true },
    });
    // The same answer again records nothing.
    expect(
      (await setNotificationCategory(scope, { category: "rewards", enabled: false })).changed,
    ).toBe(false);
    await setNotificationCategory(scope, { category: "rewards", enabled: true });
    const records = await db()
      .select()
      .from(notificationCategoryConsents)
      .where(eq(notificationCategoryConsents.userId, user.id))
      .orderBy(notificationCategoryConsents.createdAt, notificationCategoryConsents.id);
    expect(records.map((r) => [r.category, r.enabled, r.actorId, r.wordingVersion])).toEqual([
      ["rewards", false, user.id, NOTIFICATION_CATEGORY_CONSENT_VERSION],
      ["rewards", true, user.id, NOTIFICATION_CATEGORY_CONSENT_VERSION],
    ]);
    expect(records.every((r) => /^[0-9a-f]{64}$/.test(r.wordingHash))).toBe(true);

    const data = await readDsarData(SYSTEM, user.id, () => "");
    expect(data.notification_categories).toEqual([
      expect.objectContaining({ category: "rewards", enabled: false, current: true }),
      expect.objectContaining({ category: "rewards", enabled: true, current: true }),
    ]);
  });

  it("a preference changed without a consent record is refused at commit, for the customer and the owner alike", async () => {
    const user = await makeUser();
    const scope = mintCustomerScope({ userId: user.id });
    await expect(
      transaction(scope, (tx) =>
        withScope(
          scope,
          (q) => q.insert(notificationPreferences).values({ userId: user.id, offers: false }),
          tx,
        ),
      ),
    ).rejects.toThrow();
    await expect(
      db().insert(notificationPreferences).values({ userId: user.id, reminders: false }),
    ).rejects.toThrow();
    expect(
      await db()
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, user.id)),
    ).toEqual([]);
    // Records are append-only.
    await setNotificationCategory(scope, { category: "offers", enabled: false });
    await expect(
      db()
        .update(notificationCategoryConsents)
        .set({ enabled: true })
        .where(eq(notificationCategoryConsents.userId, user.id)),
    ).rejects.toThrow();
  });

  it("a customer can't read or write another's preferences or records", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    await setNotificationCategory(mintCustomerScope({ userId: a.id }), {
      category: "offers",
      enabled: false,
    });
    const asB = mintCustomerScope({ userId: b.id });
    expect(await withScope(asB, (q) => q.select().from(notificationPreferences))).toEqual([]);
    expect(await withScope(asB, (q) => q.select().from(notificationCategoryConsents))).toEqual([]);
    await expect(
      transaction(asB, (tx) =>
        withScope(
          asB,
          (q) =>
            q.insert(notificationCategoryConsents).values({
              userId: a.id,
              category: "offers",
              enabled: true,
              wordingVersion: "x",
              wordingHash: "0".repeat(64),
              actorId: b.id,
            }),
          tx,
        ),
      ),
    ).rejects.toThrow();
    const updated = await withScope(asB, (q) =>
      q
        .update(notificationPreferences)
        .set({ offers: true })
        .where(inArray(notificationPreferences.userId, [a.id]))
        .returning({ userId: notificationPreferences.userId }),
    );
    expect(updated).toEqual([]);
    expect(await readOwnCategoryPreferences(mintCustomerScope({ userId: a.id }))).toMatchObject({
      offers: false,
    });
  });
});
