import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerProfiles,
  feedback,
  feedbackReplies,
  memberships,
  notifications,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { withScope } from "@/server/repos/_base";
import { OWN_FEEDBACK_SHOWN, readOwnFeedback } from "@/server/repos/feedback";
import { type InboxCursor, readRatingSummary } from "@/server/repos/feedback-inbox";
import { listFeedback, REPLY_MESSAGES, replyToFeedback } from "@/server/services/feedback-inbox";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-03: the shop's inbox and its one reply (PRODUCT §7, COMPLIANCE §1). */
const DAY = 86_400_000;

async function team(shopId: string, role: "owner" | "staff" = "owner"): Promise<ShopScope> {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
}

async function shopWithOwner() {
  const shop = await makeShop({ status: "active" });
  return { shop, owner: await team(shop.id) };
}

async function customer(shopId: string, fullName = "Aisha Khan") {
  const u = await makeUser();
  await makeCustomerProfile(u.id, { fullName });
  const m = await makeMembership(u.id, shopId);
  return { userId: u.id, membershipId: m.id, scope: mintCustomerScope({ userId: u.id }) };
}

async function write(
  shopId: string,
  membershipId: string,
  over: Partial<typeof feedback.$inferInsert> = {},
): Promise<string> {
  const id = newId();
  await db()
    .insert(feedback)
    .values({ id, shopId, membershipId, stars: 4, idempotencyKey: newId(), ...over });
  return id;
}

const reply = (scope: ShopScope, feedbackId: string, body = "Thank you") =>
  replyToFeedback(scope, { feedbackId, body, ip: "127.0.0.1" });

const refusal = (run: Promise<unknown>) =>
  run.then(
    () => "accepted",
    (err: unknown) => {
      if (err instanceof AppError) return `${err.code}: ${err.message}`;
      throw err;
    },
  );

describe("[P3-03] feedback inbox", () => {
  it("[P3-03] shows owner and staff the shop's own feedback, with the first name only", async () => {
    const { shop, owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId, { note: "<b>Cold</b> coffee", stars: 2 });
    for (const scope of [owner, await team(shop.id, "staff")]) {
      const page = await listFeedback(scope, { limit: 25 });
      expect(page.next).toBeNull();
      expect(page.rows).toMatchObject([
        { id, stars: 2, note: "<b>Cold</b> coffee", customerName: "Aisha", reply: null },
      ]);
    }
    expect((await listFeedback(other.owner, { limit: 25 })).rows).toEqual([]);
    expect((await listFeedback(other.owner, { id, limit: 1 })).rows).toEqual([]);
  });

  it("[P3-03] keeps feedback from a member who left, and from an erased one as a former member", async () => {
    const { shop, owner } = await shopWithOwner();
    const left = await customer(shop.id, "Leo Left");
    const erased = await customer(shop.id, "Former member");
    const fromLeft = await write(shop.id, left.membershipId);
    const fromErased = await write(shop.id, erased.membershipId);
    await db()
      .update(memberships)
      .set({ leftAt: new Date() })
      .where(eq(memberships.id, left.membershipId));
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, erased.userId));
    const { rows } = await listFeedback(owner, { limit: 25 });
    expect(new Map(rows.map((r) => [r.id, [r.customerName, r.customerLeft]]))).toEqual(
      new Map([
        [fromLeft, ["Leo", true]],
        [fromErased, [null, false]],
      ]),
    );
    for (const id of [fromLeft, fromErased])
      expect(await refusal(reply(owner, id))).toBe(`CONFLICT: ${REPLY_MESSAGES.gone}`);
  });

  it("[P3-03] filters by stars, date and replied", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const old = await write(shop.id, c.membershipId, {
      stars: 1,
      createdAt: new Date(Date.now() - 10 * DAY),
    });
    const recent = await write(shop.id, c.membershipId, { stars: 5 });
    await reply(owner, recent);
    const ids = async (query: Partial<Parameters<typeof listFeedback>[1]>) =>
      (await listFeedback(owner, { limit: 25, ...query })).rows.map((r) => r.id);
    expect(await ids({})).toEqual([recent, old]);
    expect(await ids({ stars: 1 })).toEqual([old]);
    expect(await ids({ since: new Date(Date.now() - 7 * DAY) })).toEqual([recent]);
    expect(await ids({ replied: true })).toEqual([recent]);
    expect(await ids({ replied: false })).toEqual([old]);
  });

  it("[P3-03] pages through over 1,000 rows without a gap or a repeat, also within one instant", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    // Groups of 7 share one instant; the rest differ by a microsecond.
    await db().execute(sql`
      INSERT INTO feedback (id, shop_id, membership_id, stars, idempotency_key, created_at)
      SELECT gen_random_uuid(), ${shop.id}::uuid, ${c.membershipId}::uuid, 1 + n % 5, gen_random_uuid(),
             now() - (n / 7) * interval '1 microsecond'
        FROM generate_series(1, 1003) n`);
    const seen: string[] = [];
    let before: InboxCursor | null = null;
    do {
      const page: Awaited<ReturnType<typeof listFeedback>> = await listFeedback(owner, {
        before,
        limit: 50,
      });
      seen.push(...page.rows.map((r) => r.id));
      before = page.next;
    } while (before);
    expect(seen).toHaveLength(1003);
    expect(new Set(seen).size).toBe(1003);
  });

  it("[P3-03] average: one decimal with its count, over every rating; none is null", async () => {
    const { shop, owner } = await shopWithOwner();
    expect(await readRatingSummary(owner)).toEqual({ count: 0, average: null });
    const c = await customer(shop.id);
    // 1 + 2 + 5 + 5 = 13; 13 / 4 = 3.25 → 3.3
    for (const stars of [1, 2, 5, 5]) await write(shop.id, c.membershipId, { stars });
    expect(await readRatingSummary(owner)).toEqual({ count: 4, average: 3.3 });
    expect(await readRatingSummary((await shopWithOwner()).owner)).toEqual({
      count: 0,
      average: null,
    });
  });
});

describe("[P3-03] replying", () => {
  it("[P3-03] one reply, whatever the rating: the customer gets a notice with ids only", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    for (const stars of [1, 5]) {
      const id = await write(shop.id, c.membershipId, { stars });
      const body = "Sorry <script>alert(1)</script> 💛";
      await reply(owner, id, body);
      const [row] = (await listFeedback(owner, { id, limit: 1 })).rows;
      expect(row?.reply).toMatchObject({ body });
      const notices = await db()
        .select()
        .from(notifications)
        .where(sql`${notifications.payload}->>'feedbackId' = ${id}`);
      expect(notices).toMatchObject([
        { userId: c.userId, type: "feedback_reply", payload: { shopId: shop.id, feedbackId: id } },
      ]);
      const [log] = await db().select().from(auditLogs).where(eq(auditLogs.entityId, id));
      expect(log).toMatchObject({ action: "feedback.replied", meta: { length: 33 } });
    }
  });

  it("[P3-03] two people replying at once: one succeeds, the other is told and sees that reply", async () => {
    const { shop, owner } = await shopWithOwner();
    const staff = await team(shop.id, "staff");
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId);
    const results = await Promise.all([
      refusal(reply(owner, id, "From the owner")),
      refusal(reply(staff, id, "From staff")),
    ]);
    expect(results.sort()).toEqual([`CONFLICT: ${REPLY_MESSAGES.again}`, "accepted"].sort());
    expect(await refusal(reply(owner, id))).toBe(`CONFLICT: ${REPLY_MESSAGES.again}`);
    const stored = await db()
      .select()
      .from(feedbackReplies)
      .where(eq(feedbackReplies.feedbackId, id));
    expect(stored).toHaveLength(1);
    const [seen] = (await listFeedback(staff, { id, limit: 1 })).rows;
    expect(seen?.reply?.body).toBe(stored[0]?.body);
    expect(
      await db().$count(notifications, sql`${notifications.payload}->>'feedbackId' = ${id}`),
    ).toBe(1);
  });

  it("[P3-03] a restricted shop reads its feedback but can't reply", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId);
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    expect(await refusal(reply(owner, id))).toMatch(/^PLAN_RESTRICTED: Your plan has lapsed/);
    expect((await listFeedback(owner, { limit: 25 })).rows).toHaveLength(1);
  });
});

describe("[P3-03] feedback replies: the database's own wall", () => {
  it("[P3-03] no shop role can change or delete feedback or a reply, or read who replied", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId);
    await reply(owner, id);
    for (const scope of [owner, await team(shop.id, "staff")])
      for (const q of [
        sql`UPDATE feedback SET stars = 5`,
        sql`DELETE FROM feedback`,
        sql`UPDATE feedback_replies SET body = 'x'`,
        sql`DELETE FROM feedback_replies`,
        sql`SELECT replied_by FROM feedback_replies`,
      ])
        await expect(withScope(scope, (tx) => tx.execute(q))).rejects.toMatchObject({
          cause: { code: "42501" },
        });
  });

  it("[P3-03] refuses a reply to another shop's feedback, in someone else's name or with another time", async () => {
    const a = await shopWithOwner();
    const b = await shopWithOwner();
    const c = await customer(a.shop.id);
    const id = await write(a.shop.id, c.membershipId);
    const insert = (scope: ShopScope, shopId: string, by: string, at = sql`now()`) =>
      withScope(scope, (tx) =>
        tx.execute(sql`INSERT INTO feedback_replies (feedback_id, shop_id, body, replied_by, created_at)
                       VALUES (${id}::uuid, ${shopId}::uuid, 'Hi', ${by}::uuid, ${at})`),
      );
    const refused = { cause: { code: "42501" } };
    await expect(insert(b.owner, b.shop.id, b.owner.userId)).rejects.toMatchObject(refused);
    await expect(insert(b.owner, a.shop.id, b.owner.userId)).rejects.toMatchObject(refused);
    await expect(insert(a.owner, a.shop.id, b.owner.userId)).rejects.toMatchObject(refused);
    await expect(
      insert(a.owner, a.shop.id, a.owner.userId, sql`now() - interval '1 day'`),
    ).rejects.toMatchObject(refused);
    await insert(a.owner, a.shop.id, a.owner.userId);
  });

  it("[P3-03] the customer reads the reply to their own feedback; other customers and shops read nothing", async () => {
    const { shop, owner } = await shopWithOwner();
    const [mine, theirs] = [await customer(shop.id), await customer(shop.id)];
    const id = await write(shop.id, mine.membershipId);
    await reply(owner, id, "See you soon");
    const read = (scope: Parameters<typeof withScope>[0]) =>
      withScope(scope, async (tx) => [
        ...(await tx.execute(sql`SELECT body FROM feedback_replies WHERE feedback_id = ${id}`)),
      ]);
    expect(await read(mine.scope)).toEqual([{ body: "See you soon" }]);
    expect(await read(theirs.scope)).toEqual([]);
    expect(await read((await shopWithOwner()).owner)).toEqual([]);
  });
});

describe("[P3-03] the customer's own feedback", () => {
  it("[P3-03] every rating reads the same: the customer's own words and the shop's reply, for that shop only", async () => {
    const { shop, owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const [mine, theirs] = [await customer(shop.id), await customer(shop.id)];
    const elsewhere = await makeMembership(mine.userId, other.shop.id);
    const ids = new Map<number, string>();
    for (const stars of [1, 2, 3, 4, 5]) {
      const id = await write(shop.id, mine.membershipId, { stars, note: "<i>Hi</i>" });
      await reply(owner, id, "Thanks <b>you</b>");
      ids.set(stars, id);
    }
    const theirId = await write(shop.id, theirs.membershipId, { note: "Theirs" });
    const elsewhereId = await write(other.shop.id, elsewhere.id);
    const rows = await readOwnFeedback(mine.scope, shop.id);
    expect(new Map(rows.map((r) => [r.stars, r.id]))).toEqual(ids);
    for (const r of rows)
      expect(r).toEqual({
        id: r.id,
        stars: r.stars,
        chips: [],
        note: "<i>Hi</i>",
        createdAt: expect.any(Date) as Date,
        reply: { body: "Thanks <b>you</b>", at: expect.any(Date) as Date },
      });
    const seen = async (scope: Parameters<typeof readOwnFeedback>[0], shopId: string) =>
      (await readOwnFeedback(scope, shopId)).map((r) => [r.id, r.reply]);
    expect(await seen(theirs.scope, shop.id)).toEqual([[theirId, null]]);
    expect(await seen(mine.scope, other.shop.id)).toEqual([[elsewhereId, null]]);
    expect(await seen(theirs.scope, other.shop.id)).toEqual([]);
    // The shop's owner, signed in as a customer, sees none of their members' feedback.
    expect(await seen(mintCustomerScope({ userId: owner.userId }), shop.id)).toEqual([]);
  });

  it("[P3-03] the newest first, a new reply bringing old feedback back to the top", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const ids: string[] = [];
    for (let day = 0; day < OWN_FEEDBACK_SHOWN + 2; day++)
      ids.push(
        await write(shop.id, c.membershipId, {
          createdAt: new Date(Date.now() - (day + 1) * DAY),
        }),
      );
    const shown = async () => (await readOwnFeedback(c.scope, shop.id)).map((r) => r.id);
    expect(await shown()).toEqual(ids.slice(0, OWN_FEEDBACK_SHOWN));
    const oldest = ids.at(-1) ?? "";
    await reply(owner, oldest);
    expect(await shown()).toEqual([oldest, ...ids.slice(0, OWN_FEEDBACK_SHOWN - 1)]);
  });
});
