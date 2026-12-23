import { eq, sql } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { rewards } from "@/server/db/schema";
import { runPointsExpiry } from "@/server/services/points-expiry-job";
import { approvedVisit } from "@/server/testing/visits";
import { keepFacts, openDatabase } from "./facts";
import { makeAdmin, makeMembership, makeStaff } from "../../fixtures/factories";
import { addPhotos, force, movable, person, suspend } from "../../support/shop-move-fixtures";

/** Three UK shops that move, and one that stays, with what the plan's edge cases name (docs/plans §11). */
beforeAll(openDatabase);

it("[P6-01] rehearsal: staging has three shops to move and one that stays", async () => {
  const a = await movable({ trading: true });
  const b = await movable({ trading: true, member: a.member });
  const c = await movable({ trading: true });
  const stays = await movable({ trading: true, member: a.member });
  await addPhotos(a.shop.id);
  await addPhotos(b.shop.id);
  await addPhotos(stays.shop.id);

  const crowd = await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      person(`crowd${String(i)}`, `+44791112${String(4_000 + i)}`),
    ),
  );
  for (const [i, p] of crowd.entries()) {
    const m = await makeMembership(p.id, i % 3 === 0 ? b.shop.id : a.shop.id);
    for (let v = 0; v <= i % 12; v++)
      await approvedVisit(m, { amountPence: 105 * (v + 1), items: ["Tea", "Naïve cake"] });
  }
  const [objector, refuser, noOffers, leaver, former, barista, lapsing] = await Promise.all([
    person("objector", "+447911123461"),
    person("refuser"),
    person("nooffers"),
    person("leaver", "+447911123462"),
    person("exteam", "+447911123463"),
    person("barista"),
    person("lapsing"),
  ]);
  const visits = async (userId: string, n: number, over = {}) => {
    const m = await makeMembership(userId, a.shop.id, over);
    for (let v = 0; v < n; v++) await approvedVisit(m, { amountPence: 200 });
    return m;
  };
  await visits(objector.id, 3, { marketingOptIn: true });
  const no = await visits(refuser.id, 1, { marketingOptIn: false });
  await visits(noOffers.id, 1, { marketingOptIn: true, muted: true });
  const left = await visits(leaver.id, 2);
  const lapses = await visits(lapsing.id, 2);
  await makeStaff(a.shop.id, barista.id, "staff");
  await makeStaff(a.shop.id, former.id, "staff", { active: false });
  // The owner of one shop is a member of another.
  await approvedVisit(await makeMembership(a.owner.id, b.shop.id), { amountPence: 300 });

  const [reward] = await db()
    .select({ id: rewards.id })
    .from(rewards)
    .where(eq(rewards.shopId, a.shop.id))
    .limit(1);
  if (!reward) throw new Error("nobody earned a reward");
  await force(
    sql`INSERT INTO notification_preferences (user_id, offers) VALUES (${noOffers.id}, false)`,
    sql`UPDATE memberships SET left_at = now() WHERE id = ${left.id}`,
    sql`UPDATE rewards SET redeemed_at = now() WHERE id = ${reward.id}`,
    // Lapses in 20 days: warned on staging, by the job itself, just below.
    sql`UPDATE loyalty_programs SET expiry_months = 12 WHERE shop_id = ${a.shop.id}`,
    sql`UPDATE memberships SET last_visit_at = now() - interval '12 months' + interval '20 days' WHERE id = ${lapses.id}`,
    // Closed for five days last month, then open again.
    sql`INSERT INTO shop_suspensions (id, shop_id, suspended_at, suspended_by, reason, restored_at, restored_by, restore_reason)
        VALUES (${newId()}, ${a.shop.id}, now() - interval '30 days', ${newId()}, 'Paperwork was missing.',
                now() - interval '25 days', ${newId()}, 'Paperwork arrived.')`,
  );
  const run = await runPointsExpiry(systemScope("shop-move rehearsal"));
  expect(run).toMatchObject({ warned30: 1, expired: 0 });
  for (const w of [a, b, c]) await suspend(w.shop.id);

  const admin = await person("admin");
  await makeAdmin(admin.id, "support");
  const details = (...people: { name: string; email: string; phone: string | null }[]) =>
    people.flatMap((p) => [p.name, p.email, ...(p.phone ? [p.phone] : [])]);
  keepFacts({
    codes: [a, b, c].map((w) => w.shop.shopCode),
    shops: [a, b, c].map((w) => w.shop.id),
    admin: admin.id,
    objector: objector.id,
    former: former.id,
    refuser: { userId: refuser.id, membershipId: no.id },
    noOffers: noOffers.id,
    lapsing: { userId: lapsing.id, membershipId: lapses.id },
    owner: { ...a.owner, applicationId: a.applicationId },
    member: {
      id: a.member.id,
      phone: a.member.phone ?? "",
      membershipId: a.membership.id,
      shopId: a.shop.id,
    },
    moved: details(
      a.owner,
      a.member,
      b.owner,
      c.owner,
      c.member,
      ...crowd,
      refuser,
      leaver,
      barista,
    ),
    leftOut: [...details(objector, former), stays.owner.email],
  });
});
