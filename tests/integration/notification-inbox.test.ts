import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { MARKETING_CONSENT_VERSION, marketingConsentText } from "@/lib/marketing-consent";
import { INBOX_PAGE_MAX } from "@/lib/notification-inbox";
import { encodeCursor } from "@/lib/page-cursor";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  feedback,
  feedbackReplies,
  marketingConsents,
  memberships,
  notifications,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { INBOX_GROUP, inboxTypesFor } from "@/server/notifications/inbox";
import { NOTIFICATION_TYPES, type NotificationType } from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import { listOwnNotificationShops, listOwnOffersPromptShops } from "@/server/repos/memberships";
import { listOwnInbox } from "@/server/repos/notifications";
import { CONSENT_OUTDATED } from "@/server/services/join";
import { setShopMarketing } from "@/server/services/membership";
import {
  countInboxUnread,
  loadInbox,
  loadInboxItem,
  markAllNotificationsRead,
  markNotificationRead,
  parseInboxSearch,
} from "@/server/services/notification-inbox";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import { makeMembership, makeShop, makeUser } from "@/server/testing/factories";
import { sampleNotificationPayloads } from "@/server/testing/notification-samples";

/**
 * P3-07 step C: the customer's inbox (security design MUST 14) and the settings' opt-in switch (MUST 15). Every query is
 * the caller's own rows; another user's id is the same "not found" as an unknown one; mark all read changes only the
 * caller's unread rows; the cursor is (created_at, id), so equal times neither skip nor repeat a row.
 */
/** A time in this month's partition (the test database keeps the current month and the ones ahead). */
const MONTH_START = (() => {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 1);
})();
const inMonth = (ms: number): Date => new Date(Math.min(MONTH_START + ms, Date.now()));

async function seed(
  userId: string,
  shopId: string,
  rows: Array<{
    type: NotificationType;
    at: Date;
    read?: boolean;
    payload?: Record<string, unknown>;
  }>,
): Promise<string[]> {
  const samples = sampleNotificationPayloads(shopId);
  const values = rows.map((r) => ({
    id: newId(),
    userId,
    shopId,
    type: r.type,
    category: NOTIFICATION_TYPES[r.type].category,
    payload: r.payload ?? samples[r.type],
    createdAt: r.at,
    readAt: r.read ? r.at : null,
  }));
  await db().insert(notifications).values(values);
  return values.map((v) => v.id);
}

describe("[P3-07] notification inbox", () => {
  it("[P3-07] every registry type sits under one chip or only under All; the chips' type lists don't overlap", () => {
    expect(Object.keys(INBOX_GROUP).sort()).toEqual(Object.keys(NOTIFICATION_TYPES).sort());
    const offers = inboxTypesFor("offers") ?? [];
    const rewards = inboxTypesFor("rewards") ?? [];
    const shopsList = inboxTypesFor("shops") ?? [];
    expect(inboxTypesFor("all")).toBeNull();
    expect(new Set([...offers, ...rewards, ...shopsList]).size).toBe(
      offers.length + rewards.length + shopsList.length,
    );
    expect(offers).toContain("private_offer");
    expect(rewards).toContain("request_approved");
    expect(shopsList).toContain("feedback_reply");
  });

  it("[P3-07] pages by (created_at, id): rows with the same time are neither skipped nor repeated; the limit stops at 50", async () => {
    const shop = await makeShop();
    const me = await makeUser();
    await makeMembership(me.id, shop.id);
    const same = inMonth(60 * 60_000);
    const ids = await seed(
      me.id,
      shop.id,
      Array.from({ length: 7 }, (_, i) => ({
        type: "request_approved" as const,
        at: i < 5 ? same : inMonth(60 * 60_000 - i * 60_000),
      })),
    );
    const scope = mintCustomerScope({ userId: me.id });
    const seen: string[] = [];
    let before = null;
    for (let i = 0; i < 5; i++) {
      const page = await listOwnInbox(scope, { types: null, before, limit: 2 });
      seen.push(...page.rows.map((r) => r.id));
      before = page.next;
      if (!before) break;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
    // Over-asking is clamped; asking for nothing still returns a page.
    const many = Array.from({ length: INBOX_PAGE_MAX + 5 }, () => ({
      type: "reward_redeemed" as const,
      at: inMonth(0),
    }));
    await seed(me.id, shop.id, many);
    expect(
      (await listOwnInbox(scope, { types: null, before: null, limit: 500 })).rows,
    ).toHaveLength(INBOX_PAGE_MAX);
    expect((await listOwnInbox(scope, { types: null, before: null, limit: 0 })).rows).toHaveLength(
      1,
    );
  });

  it("[P3-07] filters show their chip's types; unread counts per chip; only the caller's rows", async () => {
    const shop = await makeShop({ name: "Brew & Bloom Café" });
    const [me, other] = [await makeUser(), await makeUser()];
    await makeMembership(me.id, shop.id);
    await makeMembership(other.id, shop.id);
    const now = Date.now();
    await seed(me.id, shop.id, [
      { type: "private_offer", at: new Date(now - 1_000) },
      { type: "request_approved", at: new Date(now - 2_000) },
      { type: "request_approved", at: new Date(now - 3_000), read: true },
      { type: "feedback_reply", at: new Date(now - 4_000) },
      { type: "data_export_ready", at: new Date(now - 5_000) },
    ]);
    await seed(other.id, shop.id, [{ type: "private_offer", at: new Date(now) }]);
    const scope = mintCustomerScope({ userId: me.id });
    expect(await countInboxUnread(scope)).toEqual({ all: 4, offers: 1, rewards: 1, shops: 1 });
    const all = await loadInbox(scope, { filter: "all", before: null });
    expect(all.items.map((i) => i.type)).toEqual([
      "private_offer",
      "request_approved",
      "request_approved",
      "feedback_reply",
      "data_export_ready",
    ]);
    expect(all.items.map((i) => i.unread)).toEqual([true, true, false, true, true]);
    expect(all.items[0]).toMatchObject({
      title: "An offer for you",
      body: "Brew & Bloom Café sent you a private offer.",
      shopName: "Brew & Bloom Café",
      group: "offers",
    });
    const rewards = await loadInbox(scope, { filter: "rewards", before: null });
    expect(rewards.items.map((i) => i.type)).toEqual(["request_approved", "request_approved"]);
    expect((await loadInbox(scope, { filter: "offers", before: null })).items).toHaveLength(1);
    expect(rewards.next).toBeNull();
  });

  it("[P3-07] another user's notification id gets the same not-found as an unknown id, for reading and marking", async () => {
    const shop = await makeShop();
    const [me, other] = [await makeUser(), await makeUser()];
    const [theirs] = await seed(other.id, shop.id, [{ type: "request_approved", at: new Date() }]);
    const [mine] = await seed(me.id, shop.id, [{ type: "request_approved", at: new Date() }]);
    const scope = mintCustomerScope({ userId: me.id });
    expect(await loadInboxItem(scope, theirs ?? "")).toBeNull();
    expect(await loadInboxItem(scope, newId())).toBeNull();
    const refused = async (id: string) =>
      markNotificationRead(scope, id).then(
        () => null,
        (e: unknown) => (e instanceof AppError ? `${e.code}: ${e.message}` : String(e)),
      );
    const a = await refused(theirs ?? "");
    expect(a).toMatch(/^NOT_FOUND/);
    expect(await refused(newId())).toBe(a);
    const [row] = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.id, theirs ?? ""));
    expect(row?.readAt).toBeNull();
    expect(await markNotificationRead(scope, mine ?? "")).toEqual({ read: true });
    expect(await markNotificationRead(scope, mine ?? "")).toEqual({ read: false });
  });

  it("[P3-07] the detail panel loads the caller's own notice with its copy; reading it writes nothing", async () => {
    const shop = await makeShop({ name: "Corner Deli" });
    const me = await makeUser();
    await makeMembership(me.id, shop.id);
    const [mine] = await seed(me.id, shop.id, [{ type: "private_offer", at: new Date() }]);
    const scope = mintCustomerScope({ userId: me.id });
    const item = await loadInboxItem(scope, mine ?? "");
    expect(item).toMatchObject({
      id: mine,
      type: "private_offer",
      group: "offers",
      shopName: "Corner Deli",
      title: "An offer for you",
      body: "Corner Deli sent you a private offer.",
      unread: true,
    });
    expect(item?.path).toMatch(/^\//);
    // Opening the panel is a render: only the actions mark a notice read.
    expect((await countInboxUnread(scope)).all).toBe(1);
  });

  it("[P5-14] each row carries its own shop's country, and its text is on that clock; no shop, no country", async () => {
    const me = await makeUser();
    const uk = await makeShop({ name: "Corner Deli" });
    const riyadh = await makeShop({ name: "Karak House", country: "SA" });
    const until = "2026-12-23T21:30:00.000Z";
    for (const shop of [uk, riyadh])
      await seed(me.id, shop.id, [
        { type: "redeem_codes_paused", at: new Date(), payload: { shopId: shop.id, until } },
      ]);
    await db()
      .insert(notifications)
      .values({
        id: newId(),
        userId: me.id,
        shopId: null,
        type: "report_received",
        category: NOTIFICATION_TYPES.report_received.category,
        payload: sampleNotificationPayloads(uk.id).report_received,
        createdAt: new Date(),
      });
    const { items } = await loadInbox(mintCustomerScope({ userId: me.id }), {
      filter: "all",
      before: null,
    });
    const of = (name: string | null) => items.find((i) => i.shopName === name);
    expect(of("Corner Deli")?.country).toBe("GB");
    expect(of("Corner Deli")?.body).toContain("until 21:30.");
    expect(of("Karak House")?.country).toBe("SA");
    expect(of("Karak House")?.body).toContain("until 00:30.");
    expect(of(null)).toBeDefined();
    expect(of(null)).not.toHaveProperty("country");
  });

  it("[P3-07] loadInbox hands back an encoded cursor that the URL parser accepts and that continues the list", async () => {
    const shop = await makeShop();
    const me = await makeUser();
    await makeMembership(me.id, shop.id);
    const now = Date.now();
    const ids = await seed(me.id, shop.id, [
      { type: "request_approved", at: new Date(now - 1_000) },
      { type: "request_approved", at: new Date(now - 2_000) },
      { type: "request_approved", at: new Date(now - 3_000) },
    ]);
    const scope = mintCustomerScope({ userId: me.id });
    const first = await loadInbox(scope, { filter: "all", before: null, limit: 2 });
    expect(first.items.map((i) => i.id)).toEqual(ids.slice(0, 2));
    expect(first.next).toEqual(expect.any(String));
    // The cursor makes the round trip through the page's query string (?before=…).
    const { before } = parseInboxSearch({ filter: "all", before: first.next ?? "" });
    expect(before).not.toBeNull();
    const second = await loadInbox(scope, { filter: "all", before, limit: 2 });
    expect(second.items.map((i) => i.id)).toEqual(ids.slice(2));
    expect(second.next).toBeNull();
    expect(second.unread.all).toBe(3);
  });

  it("[P3-07] a notice without a shop shows no shop name and still loads in the list and the panel", async () => {
    const shop = await makeShop();
    const me = await makeUser();
    const id = newId();
    await db()
      .insert(notifications)
      .values({
        id,
        userId: me.id,
        shopId: null,
        type: "data_export_ready",
        category: NOTIFICATION_TYPES.data_export_ready.category,
        payload: sampleNotificationPayloads(shop.id).data_export_ready,
        createdAt: new Date(),
      });
    const scope = mintCustomerScope({ userId: me.id });
    const list = await loadInbox(scope, { filter: "all", before: null });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id, shopName: null, unread: true });
    expect(list.items[0]?.title).toEqual(expect.any(String));
    expect(await loadInboxItem(scope, id)).toEqual(list.items[0]);
  });

  it("[P3-07] mark all read changes only the caller's unread rows; read rows keep their time", async () => {
    const shop = await makeShop();
    const [me, other] = [await makeUser(), await makeUser()];
    const old = inMonth(0);
    await seed(me.id, shop.id, [
      { type: "request_approved", at: new Date() },
      { type: "private_offer", at: new Date() },
      { type: "reward_redeemed", at: old, read: true },
    ]);
    await seed(other.id, shop.id, [{ type: "request_approved", at: new Date() }]);
    const scope = mintCustomerScope({ userId: me.id });
    expect(await markAllNotificationsRead(scope)).toEqual({ marked: 2 });
    expect(await markAllNotificationsRead(scope)).toEqual({ marked: 0 });
    expect((await countInboxUnread(scope)).all).toBe(0);
    const rows = await db().select().from(notifications).where(eq(notifications.userId, me.id));
    expect(rows.find((r) => r.type === "reward_redeemed")?.readAt?.toISOString()).toBe(
      old.toISOString(),
    );
    const [theirs] = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.userId, other.id));
    expect(theirs?.readAt).toBeNull();
  });

  it("[P3-07] the unread counts read the partial unread index on every partition (P3-C close L7)", async () => {
    const user = await makeUser();
    const plan = await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = await tx.execute<{ "QUERY PLAN": string }>(sql`
        EXPLAIN SELECT type, count(*) FROM notifications
         WHERE user_id = ${user.id}::uuid AND read_at IS NULL GROUP BY type`);
      return [...rows].map((r) => r["QUERY PLAN"]).join("\n");
    });
    const partitions = plan.match(/on notifications_\d{6}\b/g) ?? [];
    expect(partitions.length).toBeGreaterThan(0);
    expect(plan.match(/notifications_\d{6}_user_id_type_idx/g)?.length).toBe(partitions.length);
  });

  it("[P3-07] C-206: a reply notice shows the shop's reply as plain text and opens that feedback on the shop page", async () => {
    const shop = await makeShop({ name: "Brew & Bloom Café" });
    const [me, other] = [await makeUser(), await makeUser()];
    const mine = await makeMembership(me.id, shop.id);
    const theirs = await makeMembership(other.id, shop.id);
    const fbMine = newId();
    const fbTheirs = newId();
    await db()
      .insert(feedback)
      .values([
        { id: fbMine, shopId: shop.id, membershipId: mine.id, stars: 2, idempotencyKey: newId() },
        {
          id: fbTheirs,
          shopId: shop.id,
          membershipId: theirs.id,
          stars: 4,
          idempotencyKey: newId(),
        },
      ]);
    const repliedBy = (await makeUser()).id;
    await db()
      .insert(feedbackReplies)
      .values([
        {
          feedbackId: fbMine,
          shopId: shop.id,
          repliedBy,
          body: "Sorry\u202E about that \u0007Aisha.\r\nWe've fixed it.",
        },
        { feedbackId: fbTheirs, shopId: shop.id, repliedBy, body: "Someone else's reply" },
      ]);
    await seed(me.id, shop.id, [
      { type: "feedback_reply", at: new Date(), payload: { shopId: shop.id, feedbackId: fbMine } },
      {
        type: "feedback_reply",
        at: new Date(Date.now() - 1000),
        payload: { shopId: shop.id, feedbackId: fbTheirs },
      },
    ]);
    const { items } = await loadInbox(mintCustomerScope({ userId: me.id }), {
      filter: "shops",
      before: null,
    });
    expect(items[0]).toMatchObject({
      title: "New reply",
      body: "Sorry about that Aisha.\nWe've fixed it.",
      path: `/shops/${shop.id}#feedback-${fbMine}`,
    });
    // Someone else's feedback id in a payload never shows their reply.
    expect(items[1]?.body).toBe("Brew & Bloom Café replied to your feedback.");
  });

  it("[P3-07] a reply notice whose feedback id isn't a uuid shows the generic copy; the inbox still loads (step C review #3)", async () => {
    const shop = await makeShop({ name: "Brew & Bloom Café" });
    const me = await makeUser();
    await makeMembership(me.id, shop.id);
    await seed(me.id, shop.id, [
      {
        type: "feedback_reply",
        at: new Date(),
        payload: { shopId: shop.id, feedbackId: "x'; --" },
      },
    ]);
    const { items } = await loadInbox(mintCustomerScope({ userId: me.id }), {
      filter: "all",
      before: null,
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.body).not.toContain("x';");
  });

  it("[P3-07] the URL's query is checked: filters are the enum, the cursor and id well-formed, the rest dropped", () => {
    const id = newId();
    const cursor = encodeCursor({ at: "2026-12-01 10:00:00.123456+00", id });
    expect(parseInboxSearch({ filter: "rewards", before: cursor, id })).toEqual({
      filter: "rewards",
      before: { at: "2026-12-01 10:00:00.123456+00", id },
      id,
    });
    expect(parseInboxSearch({ filter: "1' OR 1=1", before: "!!", id: "not-a-uuid" })).toEqual({
      filter: "all",
      before: null,
      id: null,
    });
    // Well-formed but impossible times never reach the ::timestamptz cast (step C review #2).
    for (const at of ["2026-99-99 99:99:99+00", "2026-02-30 10:00:00+00", "2026-12-01 24:00:00+00"])
      expect(parseInboxSearch({ before: encodeCursor({ at, id }) }).before, at).toBeNull();
    expect(parseInboxSearch({ filter: ["shops", "offers"], id: id.toUpperCase() })).toEqual({
      filter: "shops",
      before: null,
      id,
    });
  });
});

describe("[P3-07] the settings' offers-and-news switch (MUST 15)", () => {
  it("[P3-07] a change writes the opt-in and its consent record (source settings); the same answer again writes nothing; a non-member is refused", async () => {
    const shop = await makeShop({ name: "Brew & Bloom Café" });
    const me = await makeUser();
    const m = await makeMembership(me.id, shop.id, { marketingOptIn: false });
    const scope = mintCustomerScope({ userId: me.id });
    const set = (optedIn: boolean, shopId = shop.id) =>
      transaction(scope, (tx) => setShopMarketing(scope, shopId, optedIn, tx));
    expect(await set(true)).toEqual({ optedIn: true, changed: true });
    expect(await set(true)).toEqual({ optedIn: true, changed: false });
    const [row] = await db().select().from(memberships).where(eq(memberships.id, m.id));
    expect(row?.marketingOptIn).toBe(true);
    const records = await db()
      .select()
      .from(marketingConsents)
      .where(
        and(eq(marketingConsents.membershipId, m.id), eq(marketingConsents.source, "settings")),
      )
      .orderBy(desc(marketingConsents.createdAt));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      optedIn: true,
      userId: me.id,
      shopId: shop.id,
      source: "settings",
      wordingVersion: MARKETING_CONSENT_VERSION,
    });
    expect(records[0]?.wordingHash).toMatch(/^[0-9a-f]{64}$/);
    await expect(set(false, (await makeShop()).id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("[P3-07] the one-tap Get offers (fix-qa-1212) records source prompt with the join sheet's wording; it can only opt in", async () => {
    const shop = await makeShop({ name: "Bean & Leaf" });
    const me = await makeUser();
    const m = await makeMembership(me.id, shop.id, { marketingOptIn: false });
    const scope = mintCustomerScope({ userId: me.id });
    const prompt = (optedIn: boolean) =>
      transaction(scope, (tx) =>
        setShopMarketing(scope, shop.id, optedIn, tx, {
          source: "prompt",
          consentVersion: MARKETING_CONSENT_VERSION,
        }),
      );
    await expect(prompt(false)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await prompt(true)).toEqual({ optedIn: true, changed: true });
    expect(await prompt(true)).toEqual({ optedIn: true, changed: false }); // a double tap records once
    const records = await db()
      .select()
      .from(marketingConsents)
      .where(and(eq(marketingConsents.membershipId, m.id), eq(marketingConsents.source, "prompt"))); // the factory's join row aside
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      optedIn: true,
      source: "prompt",
      wordingVersion: MARKETING_CONSENT_VERSION,
      wordingHash: createHash("sha256")
        .update(marketingConsentText("Bean & Leaf"), "utf8")
        .digest("hex"),
    });
  });

  it("[P3-07] a Get offers card asks about live shops not answered yet; never one muted, turned off, or with offers off altogether", async () => {
    const me = await makeUser();
    const scope = mintCustomerScope({ userId: me.id });
    const ask = (shopId?: string) =>
      listOwnOffersPromptShops(scope, { limit: 3, ...(shopId ? { shopId } : {}) });
    expect(await ask()).toEqual([]);
    const join = async (
      name: string,
      over: Parameters<typeof makeMembership>[2],
      shop: Parameters<typeof makeShop>[0] = {},
    ) => {
      const s = await makeShop({ name, status: "active", ...shop });
      await makeMembership(me.id, s.id, over);
      return s;
    };
    await join("A said yes", { marketingOptIn: true });
    const muted = await join("B muted", { marketingOptIn: false, muted: true });
    await join("C closed", { marketingOptIn: false }, { status: "closed" });
    await join("D left", { marketingOptIn: false, leftAt: new Date() });
    const off = await join("E turned off", { marketingOptIn: false });
    for (const optedIn of [true, false])
      await transaction(scope, (tx) => setShopMarketing(scope, off.id, optedIn, tx));
    expect(await ask()).toEqual([]);
    // Each shop's own page asks by the same rule.
    expect(await ask(muted.id)).toEqual([]);
    expect(await ask(off.id)).toEqual([]);
    const second = await join("Second", { marketingOptIn: null });
    const first = await join("First", { marketingOptIn: false });
    const both = [
      { shopId: first.id, name: "First" },
      { shopId: second.id, name: "Second" },
    ];
    expect(await ask()).toEqual(both);
    expect(await listOwnOffersPromptShops(scope, { limit: 1 })).toEqual(both.slice(0, 1));
    expect(await ask(second.id)).toEqual(both.slice(1));
    await transaction(scope, (tx) => setShopMarketing(scope, first.id, true, tx));
    expect(await ask()).toEqual(both.slice(1));
    // Someone else's shops are never asked about.
    expect(
      await listOwnOffersPromptShops(mintCustomerScope({ userId: (await makeUser()).id }), {
        limit: 3,
        shopId: second.id,
      }),
    ).toEqual([]);
    // The global "Offers" switch off: a yes would bring nothing, so nothing is asked.
    await setNotificationCategory(scope, { category: "offers", enabled: false });
    expect(await ask()).toEqual([]);
    expect(await ask(second.id)).toEqual([]);
  });

  it("[P3-07] the one-tap Get offers (fix-qa-1212) refuses wording the person didn't see: a stale version is CONFLICT and nothing is recorded", async () => {
    const shop = await makeShop({ name: "Old Words Deli" });
    const me = await makeUser();
    const m = await makeMembership(me.id, shop.id, { marketingOptIn: false });
    const scope = mintCustomerScope({ userId: me.id });
    await expect(
      transaction(scope, (tx) =>
        setShopMarketing(scope, shop.id, true, tx, {
          source: "prompt",
          consentVersion: "2020-01-01",
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT", message: CONSENT_OUTDATED });
    const [row] = await db().select().from(memberships).where(eq(memberships.id, m.id));
    expect(row?.marketingOptIn).toBe(false);
    const records = await db()
      .select()
      .from(marketingConsents)
      .where(and(eq(marketingConsents.membershipId, m.id), eq(marketingConsents.source, "prompt")));
    expect(records).toHaveLength(0);
  });

  it("[P3-07] the one-tap Get offers (fix-qa-1212) is refused for a suspended or closed shop; the settings switch still works there, and the Offers list marks it not live", async () => {
    const me = await makeUser();
    const scope = mintCustomerScope({ userId: me.id });
    for (const status of ["suspended", "closed"] as const) {
      const shop = await makeShop({ name: `Gone ${status}` });
      const m = await makeMembership(me.id, shop.id, { marketingOptIn: false });
      await db().update(shops).set({ status }).where(eq(shops.id, shop.id));
      await expect(
        transaction(scope, (tx) =>
          setShopMarketing(scope, shop.id, true, tx, {
            source: "prompt",
            consentVersion: MARKETING_CONSENT_VERSION,
          }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [row] = await db().select().from(memberships).where(eq(memberships.id, m.id));
      expect(row?.marketingOptIn).toBe(false);
    }
    const live = await makeShop({ name: "Live Larder" });
    await makeMembership(me.id, live.id, { marketingOptIn: false });
    const list = await listOwnNotificationShops(scope);
    expect(list.map((s) => [s.name, s.live])).toEqual([
      ["Gone closed", false],
      ["Gone suspended", false],
      ["Live Larder", true],
    ]);
  });
});
