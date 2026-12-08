import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, notifications, outbox, shops, shopStaff } from "@/server/db/schema";
import { alertLowRating } from "@/server/jobs/feedback-alert-job";
import { countFeedbackAlerts, markFeedbackAlertsRead } from "@/server/repos/notifications";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-03: the shop hears about ratings of 1 and 2 (PRODUCT §7, COMPLIANCE §1). */
async function shopWithTeam() {
  const shop = await makeShop({ status: "active" });
  const [owner, staff] = [await makeUser(), await makeUser()];
  await makeStaff(shop.id, owner.id, "owner");
  await makeStaff(shop.id, staff.id, "staff");
  return { shop, owner: mintCustomerScope({ userId: owner.id }), staff: staff.id };
}

async function rated(shopId: string, stars: number) {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  const m = await makeMembership(u.id, shopId);
  const id = newId();
  await db()
    .insert(feedback)
    .values({ id, shopId, membershipId: m.id, stars, idempotencyKey: newId() });
  return { id, author: mintCustomerScope({ userId: u.id }) };
}

const alerts = (shopId: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.shopId, shopId), eq(notifications.type, "feedback_alert")));

describe("[P3-03] low-rating alert", () => {
  it("[P3-03] 1 and 2 stars tell each active team member once, also when the job runs again", async () => {
    const { shop, owner, staff } = await shopWithTeam();
    const gone = await makeUser();
    await makeStaff(shop.id, gone.id, "staff");
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, gone.id));
    for (const stars of [1, 2, 3, 4, 5]) {
      const f = await rated(shop.id, stars);
      await alertLowRating(f.author, f.id);
      await alertLowRating(f.author, f.id);
      const mine = (await alerts(shop.id)).filter((n) => n.payload["feedbackId"] === f.id);
      expect(mine.map((n) => n.userId).sort(), `${String(stars)} stars`).toEqual(
        stars <= 2 ? [owner.userId, staff].sort() : [],
      );
      for (const n of mine) expect(n.payload).toEqual({ shopId: shop.id, feedbackId: f.id });
    }
  });

  it("[P3-14] a flood is capped: 30 alerts a shop a UK day; more low ratings reach the inbox only", async () => {
    const { shop, staff } = await shopWithTeam();
    const other = await shopWithTeam();
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    const m = await makeMembership(u.id, shop.id);
    const author = mintCustomerScope({ userId: u.id });
    // UK midnight today, so a row a minute before it is yesterday's whatever the time now.
    const [day] = await db().execute<{ start: string }>(
      sql`SELECT (date_trunc('day', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London')::text AS start`,
    );
    const midnight = new Date(day?.start ?? "");
    const write = async (stars: number, at: Date) => {
      const id = newId();
      await db().insert(feedback).values({
        id,
        shopId: shop.id,
        membershipId: m.id,
        stars,
        idempotencyKey: newId(),
        createdAt: at,
      });
      return id;
    };
    // Yesterday's low ratings and today's 3–5 stars don't count towards today's 30.
    for (let i = 0; i < 3; i += 1) await write(1, new Date(midnight.getTime() - (i + 1) * 60_000));
    const ids: string[] = [];
    for (let i = 0; i < 32; i += 1) {
      if (i % 8 === 0) await write(4, new Date(midnight.getTime() + i * 1000 + 500));
      ids.push(await write(i % 2 === 0 ? 1 : 2, new Date(midnight.getTime() + i * 1000)));
    }
    for (const id of ids) await alertLowRating(author, id);
    for (const id of ids.slice(-3)) await alertLowRating(author, id);
    const alerted = new Set(
      (await alerts(shop.id)).filter((n) => n.userId === staff).map((n) => n.payload["feedbackId"]),
    );
    expect(ids.filter((id) => alerted.has(id))).toEqual(ids.slice(0, 30));
    // Another shop's flood is its own.
    const elsewhere = await rated(other.shop.id, 1);
    expect(await alertLowRating(elsewhere.author, elsewhere.id)).toEqual({ alerted: 2 });
  });

  it("[P3-03] reaches the inbox and the badge with the shop's feedback notifications off", async () => {
    const { shop, owner } = await shopWithTeam();
    await db().update(shops).set({ notifyFeedback: false }).where(eq(shops.id, shop.id));
    const f = await rated(shop.id, 1);
    await alertLowRating(f.author, f.id);
    expect(await countFeedbackAlerts(owner, shop.id)).toBe(1);
  });

  it("[P3-03] the job acts only for the customer who wrote the feedback", async () => {
    const { shop, owner } = await shopWithTeam();
    const f = await rated(shop.id, 1);
    const other = await rated(shop.id, 5);
    await alertLowRating(other.author, f.id);
    await expect(
      alertLowRating(mintShopScope({ userId: owner.userId, shopId: shop.id, role: "owner" }), f.id),
    ).rejects.toThrow(/not a customer/);
    expect(await alerts(shop.id)).toEqual([]);
  });

  it("[P3-03] refreshes the team's open dashboards", async () => {
    const { shop } = await shopWithTeam();
    const f = await rated(shop.id, 2);
    await alertLowRating(f.author, f.id);
    const hints = (await db().select().from(outbox)).filter((r) =>
      JSON.stringify(r.payload).includes(`{"id":"${shop.id}","kind":"shop"}`),
    );
    expect(hints).toHaveLength(1);
  });

  it("[P3-03] marking read clears the caller's own alerts at that shop, and nothing else", async () => {
    const a = await shopWithTeam();
    const b = await shopWithTeam();
    await makeStaff(b.shop.id, a.owner.userId, "staff");
    for (const shop of [a.shop, b.shop]) {
      const f = await rated(shop.id, 1);
      await alertLowRating(f.author, f.id);
    }
    const staffA = mintCustomerScope({ userId: a.staff });
    await markFeedbackAlertsRead(a.owner, a.shop.id);
    expect(await countFeedbackAlerts(a.owner, a.shop.id)).toBe(0);
    expect(await countFeedbackAlerts(a.owner, b.shop.id)).toBe(1);
    expect(await countFeedbackAlerts(staffA, a.shop.id)).toBe(1);
  });
});
