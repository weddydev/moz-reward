import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerProfiles,
  feedback,
  feedbackReplies,
  memberships,
  notifications,
  shops,
  shopStaff,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { eraseCustomerRow } from "@/server/repos/erasure";
import { lockFeedbackAccount, OWN_FEEDBACK_SHOWN, readOwnFeedback } from "@/server/repos/feedback";
import { type InboxCursor, insertReply, readRatingSummary } from "@/server/repos/feedback-inbox";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { FEEDBACK_MESSAGES, sendFeedback } from "@/server/services/feedback";
import { listFeedback, REPLY_MESSAGES, replyToFeedback } from "@/server/services/feedback-inbox";
import { leaveShop } from "@/server/services/membership";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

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

  it("[P3-14] the member leaving at that moment: the reply waits, then is told they left (CONFLICT, not a 500)", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let held = () => {};
    const ready = new Promise<void>((r) => (held = r));
    // The leave's own transaction, held open after it changed the membership.
    const leaving = transaction(c.scope, async (tx) => {
      expect(await leaveShop(c.scope, shop.id, tx)).toEqual({ left: true });
      held();
      await gate;
    });
    await ready;
    const replying = refusal(reply(owner, id, "Sorry about that"));
    expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
    release();
    await leaving;
    expect(await replying).toBe(`CONFLICT: ${REPLY_MESSAGES.gone}`);
    expect(
      await db().select().from(feedbackReplies).where(eq(feedbackReplies.feedbackId, id)),
    ).toEqual([]);
    expect(await db().$count(notifications, eq(notifications.userId, c.userId))).toBe(0);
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

/** The erasure job's transaction, held open after `customer_erase` until `release()` (users row locked FOR UPDATE). */
async function erasureHeldOpen(userId: string) {
  const support = await adminScope("support");
  const opened = await openCustomerDataRequest(support, {
    userId,
    kind: "deletion",
    ip: "127.0.0.1",
  });
  const system = systemScope("test: erasure racing a feedback write");
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let started = () => {};
  const ready = new Promise<void>((r) => (started = r));
  const done = transaction(system, async (tx) => {
    const out = await eraseCustomerRow(system, tx, opened.request.id);
    started();
    await gate;
    return out;
  });
  await ready;
  return { release, done };
}

async function adminScope(role: AdminScope["role"]): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

/** Waits until `n` backends of this database wait on a lock (2 s at most). */
async function lockWaiters(n: number): Promise<number> {
  let seen = 0;
  for (let i = 0; i < 200; i += 1) {
    const rows = await db().execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    seen = [...rows][0]?.n ?? 0;
    if (seen >= n) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  return seen;
}

describe("[P3-03] erasure and a reply or a note at the same moment (P3-A close, M1)", () => {
  it("[P3-03] erasure first: a reply and a send wait for it, then are refused, and nothing names the erased", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId, { note: "Cold coffee" });
    const erasure = await erasureHeldOpen(c.userId);
    const replying = refusal(reply(owner, id, "Sorry, Aisha"));
    const sending = refusal(
      transaction(c.scope, (tx) =>
        sendFeedback(
          c.scope,
          {
            shopId: shop.id,
            stars: 2,
            chips: [],
            note: "Aisha here, still cold",
            aiUsed: false,
            receiptId: null,
            idempotencyKey: newId(),
          },
          tx,
        ),
      ),
    );
    expect(await lockWaiters(2)).toBeGreaterThanOrEqual(2);
    erasure.release();
    expect(await erasure.done).toMatchObject({ outcome: "erased" });
    expect(await replying).toBe(`CONFLICT: ${REPLY_MESSAGES.gone}`);
    expect(await sending).toBe(`CONFLICT: ${FEEDBACK_MESSAGES.erased}`);
    expect(
      await db().select().from(feedbackReplies).where(eq(feedbackReplies.feedbackId, id)),
    ).toEqual([]);
    const notes = await db()
      .select({ note: feedback.note })
      .from(feedback)
      .where(eq(feedback.membershipId, c.membershipId));
    expect(notes).toEqual([{ note: null }]);
    expect(await db().$count(notifications, eq(notifications.userId, c.userId))).toBe(0);
  });

  it("[P3-03] the reply first: erasure waits for its commit, then empties it and its notice", async () => {
    const { shop, owner } = await shopWithOwner();
    const c = await customer(shop.id);
    const id = await write(shop.id, c.membershipId);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let locked = () => {};
    const ready = new Promise<void>((r) => (locked = r));
    // The reply's own steps, held open after its lock and insert.
    const replying = transaction(owner, async (tx) => {
      expect(await lockFeedbackAccount(owner, c.userId, tx)).toBe(true);
      expect(await insertReply(owner, { feedbackId: id, body: "Thanks, Aisha" }, tx)).toBe(true);
      locked();
      await gate;
    });
    await ready;
    const support = await adminScope("support");
    const opened = await openCustomerDataRequest(support, {
      userId: c.userId,
      kind: "deletion",
      ip: "127.0.0.1",
    });
    const system = systemScope("test: erasure after a held reply");
    const erasing = transaction(system, (tx) => eraseCustomerRow(system, tx, opened.request.id));
    expect(await lockWaiters(1)).toBeGreaterThanOrEqual(1);
    release();
    await replying;
    expect(await erasing).toMatchObject({ outcome: "erased", counts: { feedbackReplies: 1 } });
    const [row] = await db()
      .select()
      .from(feedbackReplies)
      .where(eq(feedbackReplies.feedbackId, id));
    expect(row?.body).toBeNull();
  });

  it("[P3-03] the account lock is only for one's own account or a member of one's own shop", async () => {
    const { shop, owner } = await shopWithOwner();
    const other = await shopWithOwner();
    const [a, b] = [await customer(shop.id), await customer(shop.id)];
    const lock = (scope: Parameters<typeof lockFeedbackAccount>[0], userId: string) =>
      transaction(scope, (tx) => lockFeedbackAccount(scope, userId, tx));
    expect(await lock(a.scope, a.userId)).toBe(true);
    expect(await lock(owner, a.userId)).toBe(true);
    await expect(lock(a.scope, b.userId)).rejects.toMatchObject({ cause: { code: "42501" } });
    await expect(lock(other.owner, a.userId)).rejects.toMatchObject({ cause: { code: "42501" } });
    // Former staff of this very shop (P3-A close security LOW): the database refuses, whatever the scope claims.
    const formerUser = await makeUser();
    await makeStaff(shop.id, formerUser.id, "staff");
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, formerUser.id)));
    const former = mintShopScope({ userId: formerUser.id, shopId: shop.id, role: "staff" });
    await expect(lock(former, a.userId)).rejects.toMatchObject({ cause: { code: "42501" } });
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, b.userId));
    expect(await lock(owner, b.userId)).toBe(false);
    // moz_rls (the definer's owner) may lock a users row, never change it.
    for (const q of [
      sql`UPDATE users SET id = id WHERE id = ${a.userId}::uuid`,
      sql`UPDATE users SET erased_at = now() WHERE id = ${a.userId}::uuid`,
    ])
      await expect(
        db().transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE moz_rls`);
          await tx.execute(q);
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});

describe("[P3-03] feedback across shops, at the database (P3-A close, M2; SECURITY §3)", () => {
  it("[P3-03] a raw SELECT with no WHERE shows shop A's feedback to no other shop, former staff or customer", async () => {
    const a = await shopWithOwner();
    const b = await shopWithOwner();
    const c = await customer(a.shop.id);
    await write(a.shop.id, c.membershipId, { note: "For shop A only" });
    const formerUser = await makeUser();
    await makeStaff(a.shop.id, formerUser.id, "staff");
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, a.shop.id), eq(shopStaff.userId, formerUser.id)));
    const former = mintShopScope({ userId: formerUser.id, shopId: a.shop.id, role: "staff" });
    const stranger = await customer(b.shop.id, "Sam Stranger");
    for (const scope of [b.owner, former, stranger.scope]) {
      const rows = await withScope(scope, async (tx) => [
        ...(await tx.execute<{ shop_id: string }>(sql`SELECT * FROM feedback`)),
      ]);
      expect(rows.filter((r) => r.shop_id === a.shop.id)).toEqual([]);
    }
  });

  it("[P3-03] a raw INSERT naming another customer's membership or another member's receipt is refused (42501)", async () => {
    const { shop } = await shopWithOwner();
    await makeProgramme(shop.id);
    const [x, y] = [await customer(shop.id), await customer(shop.id, "Yusuf Other")];
    const visit = await approvedVisit({ id: y.membershipId, userId: y.userId, shopId: shop.id });
    const insert = (membershipId: string, receiptId: string | null) =>
      withScope(x.scope, (tx) =>
        tx.execute(sql`INSERT INTO feedback (id, shop_id, membership_id, stars, idempotency_key, receipt_id)
                       VALUES (${newId()}::uuid, ${shop.id}::uuid, ${membershipId}::uuid, 5, ${newId()}, ${receiptId}::uuid)`),
      );
    const refused = { cause: { code: "42501" } };
    await expect(insert(y.membershipId, null)).rejects.toMatchObject(refused);
    await expect(insert(x.membershipId, visit.receiptId)).rejects.toMatchObject(refused);
    await insert(x.membershipId, null);
  });
});
