import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { TERMS_OF_USE_VERSION } from "@/lib/consent-versions";
import { newId } from "@/lib/id";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { REFERRAL_FLAG_RULES, REFERRER_MONTHLY_CAP } from "@/lib/referrals";
import {
  mintCustomerScope,
  mintShopScope,
  type ShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  fraudFlags,
  integrityIssues,
  ledgerEntries,
  memberships,
  notifications,
  outbox,
  pointRequests,
  referralSettings,
  referrals,
  rewards,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { flagReferralJob, screenReferralJob } from "@/server/jobs/fraud-referral";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import {
  ALREADY_DECIDED,
  approveRequest,
  rejectRequest,
  reverseAward,
} from "@/server/services/approvals";
import { claimCelebration } from "@/server/services/celebrations";
import { runIntegrityCheck } from "@/server/services/integrity-job";
import { joinShop } from "@/server/services/join";
import {
  ownInviteCode,
  readReferralSettings,
  REFERRAL_BONUS_INVALID,
  REFERRAL_SETTINGS_CHANGED,
  saveReferralSettings,
} from "@/server/services/referrals";
import { scanAward } from "@/server/services/scan-awards";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-11 step B: the owner's referral setting (plan wall) and the bonus inside the approval's transaction: both
 * sides on the friend's first approved purchase, the rule in force at that approval, the referrer's monthly cap
 * (10 paid, the 11th gets nothing, the friend still does), two approvals at once paying one pair, a referrer who
 * left, a pending screen left for later, a rejected first request, restricted shops paying and suspended ones
 * refusing, the reversal flag, and the integrity check clean after it all. Attribution and the screen: step A
 * (`referrals.test.ts`).
 */

type Shop = Awaited<ReturnType<typeof makeShop>>;
type Membership = typeof memberships.$inferSelect;
const JOBS = systemScope("referral bonus tests: integrity check");
const BONUS = 50;
/** Café classic: 1 visit = 100 gold (per visit), 1,000-gold ingots. */
const VISIT_GOLD = 100;

async function world(over: { status?: Shop["status"]; bonus?: number | null } = {}) {
  const [shop, ownerUser, staffUser] = await Promise.all([
    makeShop({ status: over.status ?? "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeStaff(shop.id, staffUser.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  const bonus = over.bonus === undefined ? BONUS : over.bonus;
  if (bonus !== null)
    await db().insert(referralSettings).values({ shopId: shop.id, bonusGold: bonus });
  return {
    shop,
    owner: mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: staffUser.id, shopId: shop.id, role: "staff" }),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const member = async (shop: Shop): Promise<Membership> =>
  makeMembership((await makeUser()).id, shop.id);

/** A referral between two members, already screened (`eligible` by default), written as the table owner. */
async function referral(
  shop: Shop,
  referrer: Membership,
  referee: Membership,
  status: "pending" | "eligible" = "eligible",
): Promise<string> {
  const id = newId();
  await db()
    .insert(referrals)
    .values({
      id,
      shopId: shop.id,
      referrerMembershipId: referrer.id,
      refereeMembershipId: referee.id,
      status,
      screenedAt: status === "pending" ? null : new Date(),
    });
  return id;
}

/** A pending request of `m`, made a minute ago. */
async function request(m: Membership): Promise<string> {
  const [row] = await db()
    .insert(pointRequests)
    .values({
      membershipId: m.id,
      userId: m.userId,
      shopId: m.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 60_000),
    })
    .returning({ id: pointRequests.id });
  if (!row) throw new Error("no request");
  return row.id;
}

const approve = (scope: ShopScope, requestId: string) =>
  transaction(scope, (tx) => approveRequest(scope, { requestId }, tx));

const visit = async (scope: ShopScope, m: Membership) => {
  const r = await approve(scope, await request(m));
  if (r.outcome !== "approved") throw new Error("not approved");
  return r;
};

const referralRow = async (id: string) => {
  const [row] = await db().select().from(referrals).where(eq(referrals.id, id));
  if (!row) throw new Error("no referral");
  return row;
};

const referralRows = (membershipId: string) =>
  db()
    .select({
      type: ledgerEntries.type,
      points: ledgerEntries.points,
      requestId: ledgerEntries.requestId,
      receiptId: ledgerEntries.receiptId,
      key: ledgerEntries.idempotencyKey,
    })
    .from(ledgerEntries)
    .where(
      and(eq(ledgerEntries.membershipId, membershipId), eq(ledgerEntries.type, "bonus_referral")),
    );

/** The notices a user got of one type, oldest first (payloads only). */
const noticesOf = async (userId: string, type: string) =>
  (
    await db()
      .select({ payload: notifications.payload })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.type, type)))
      .orderBy(notifications.createdAt)
  ).map((n) => n.payload);

const progressOf = async (id: string) => {
  const [row] = await db()
    .select({ progress: memberships.progressGold, visits: memberships.purchaseCount })
    .from(memberships)
    .where(eq(memberships.id, id));
  return row;
};

async function failure(run: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return { code: err.code, message: err.message };
    throw err;
  }
  throw new Error("expected a failure");
}

/** The SQLSTATE of a refused statement (drizzle wraps the driver's error in `cause`). */
async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

/** `n` referrals of `referrer` already paid this month (rows written as the table owner; the guard allows it). */
async function paidThisMonth(w: World, referrer: Membership, n: number, at = new Date()) {
  for (let i = 0; i < n; i++) {
    const friend = await member(w.shop);
    await db().insert(referrals).values({
      shopId: w.shop.id,
      referrerMembershipId: referrer.id,
      refereeMembershipId: friend.id,
      status: "rewarded",
      screenedAt: at,
      refereeGold: BONUS,
      referrerGold: BONUS,
      referrerOutcome: "paid",
      requestId: newId(),
      receiptId: newId(),
      decidedBy: w.owner.userId,
      decidedAt: at,
    });
  }
}

beforeEach(async () => {
  await limiterRedis().del(`${env().REDIS_KEY_PREFIX}lock:integrity-check`);
});

describe("[P3-11] referral settings (owner only, plan wall)", () => {
  it("the owner turns referrals on, changes the bonus and turns them off; the team reads it", async () => {
    const w = await world({ bonus: null });
    expect(await readReferralSettings(w.staff)).toEqual({ bonusGold: null });
    const save = (bonusGold: number | null) =>
      transaction(w.owner, (tx) =>
        saveReferralSettings(w.owner, { bonusGold, baseBonusGold: "skip" }, tx),
      );
    expect(await save(75)).toEqual({ bonusGold: 75 });
    expect(await readReferralSettings(w.staff)).toEqual({ bonusGold: 75 });
    await save(20);
    expect(await readReferralSettings(w.owner)).toEqual({ bonusGold: 20 });
    await save(null);
    expect(await readReferralSettings(w.owner)).toEqual({ bonusGold: null });
    const audits = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "referral_settings.save"), eq(auditLogs.entityId, w.shop.id)),
      );
    expect(audits.map((a) => a.meta)).toEqual(
      expect.arrayContaining([
        { bonusGold: 75, previous: null },
        { bonusGold: 20, previous: 75 },
        { bonusGold: null, previous: 20 },
      ]),
    );
  });

  it("staff can't change it; a bonus outside 1–1000 or not whole is refused; restricted and suspended shops are read-only", async () => {
    const w = await world({ bonus: null });
    expect(
      (
        await failure(() =>
          transaction(w.staff, (tx) =>
            saveReferralSettings(w.staff, { bonusGold: 10, baseBonusGold: "skip" }, tx),
          ),
        )
      ).code,
    ).toBe("FORBIDDEN");
    for (const bad of [0, 1001, 2.5, -5, Number.NaN]) {
      const f = await failure(() =>
        transaction(w.owner, (tx) =>
          saveReferralSettings(w.owner, { bonusGold: bad, baseBonusGold: "skip" }, tx),
        ),
      );
      expect(f).toEqual({ code: "VALIDATION", message: REFERRAL_BONUS_INVALID });
    }
    for (const status of ["restricted", "suspended"] as const) {
      const v = await world({ status, bonus: 10 });
      const f = await failure(() =>
        transaction(v.owner, (tx) =>
          saveReferralSettings(v.owner, { bonusGold: 30, baseBonusGold: "skip" }, tx),
        ),
      );
      expect(f.code).toBe("PLAN_RESTRICTED");
      expect(await readReferralSettings(v.owner)).toEqual({ bonusGold: 10 });
    }
    expect(await readReferralSettings(w.owner)).toEqual({ bonusGold: null });
  });

  it("[P3-14] a save opened on an older value is a CONFLICT and writes nothing (QA Q4: two tabs)", async () => {
    const w = await world({ bonus: 40 });
    const save = (bonusGold: number | null, baseBonusGold: number | null) =>
      transaction(w.owner, (tx) => saveReferralSettings(w.owner, { bonusGold, baseBonusGold }, tx));
    // Tab 1 and tab 2 both opened at 40; tab 1 saves 60, then tab 2's save of 80 (or off) is refused.
    expect(await save(60, 40)).toEqual({ bonusGold: 60 });
    for (const stale of [80, null]) {
      const f = await failure(() => save(stale, 40));
      expect(f).toEqual({ code: "CONFLICT", message: REFERRAL_SETTINGS_CHANGED });
    }
    expect(await readReferralSettings(w.owner)).toEqual({ bonusGold: 60 });
    // Opened while off: a base of null matches only "off".
    await save(null, 60);
    expect((await failure(() => save(30, 60))).code).toBe("CONFLICT");
    expect(await save(30, null)).toEqual({ bonusGold: 30 });
    const audits = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "referral_settings.save"), eq(auditLogs.entityId, w.shop.id)),
      );
    expect(audits).toHaveLength(3);
  });

  it("another shop's owner never changes or reads this shop's setting (RLS)", async () => {
    const a = await world({ bonus: 40 });
    const b = await world({ bonus: null });
    await transaction(b.owner, (tx) =>
      saveReferralSettings(b.owner, { bonusGold: 90, baseBonusGold: "skip" }, tx),
    );
    const [row] = await db()
      .select()
      .from(referralSettings)
      .where(eq(referralSettings.shopId, a.shop.id));
    expect(row?.bonusGold).toBe(40);
    expect(await readReferralSettings(b.owner)).toEqual({ bonusGold: 90 });
  });
});

describe("[P3-11] the bonus at the friend's first approved purchase", () => {
  it("pays both sides once, in the approval's transaction: the friend's bonus with the award, the referrer's apart", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    const first = await visit(w.staff, friend);
    expect(first.referralGold).toBe(BONUS);
    expect(first.gold).toBe(VISIT_GOLD);

    const row = await referralRow(id);
    expect(row).toMatchObject({
      status: "rewarded",
      refereeGold: BONUS,
      referrerGold: BONUS,
      referrerOutcome: "paid",
      receiptId: first.receiptId,
      decidedBy: w.staff.userId,
    });
    expect(await referralRows(friend.id)).toEqual([
      {
        type: "bonus_referral",
        points: BONUS,
        requestId: first.requestId,
        receiptId: first.receiptId,
        key: `${id}:referee`,
      },
    ]);
    expect(await referralRows(referrer.id)).toEqual([
      {
        type: "bonus_referral",
        points: BONUS,
        requestId: null,
        receiptId: null,
        key: `${id}:referrer`,
      },
    ]);
    // The friend's bonus is part of their award; the referrer's bonus is gold, not a visit.
    expect(await progressOf(friend.id)).toEqual({ progress: VISIT_GOLD + BONUS, visits: 1 });
    expect(await progressOf(referrer.id)).toEqual({ progress: BONUS, visits: 0 });
    // P3-14 (FOLLOWUPS P3-11 step C): the friend's moment names the bonus its pour carries, apart from the visit's gold.
    const friendScope = mintCustomerScope({ userId: friend.userId });
    expect(await claimCelebration(friendScope)).toMatchObject({
      requestId: first.requestId,
      gold: VISIT_GOLD,
      friendBonus: BONUS,
      ingot: { from: 0, to: VISIT_GOLD + BONUS },
    });

    // The friend's second purchase pays nothing more.
    const second = await visit(w.staff, friend);
    expect(await claimCelebration(friendScope)).toMatchObject({
      requestId: second.requestId,
      friendBonus: 0,
    });
    expect(second.referralGold).toBe(0);
    expect(await referralRows(friend.id)).toHaveLength(1);
    expect(await referralRows(referrer.id)).toHaveLength(1);

    // Step C: the friend's approval notice names the bonus (first visit only); the referrer hears once.
    const approvals = await noticesOf(friend.userId, "request_approved");
    expect(approvals.map((p) => [p.requestId, p.gold, p.referralGold])).toEqual([
      [first.requestId, VISIT_GOLD, BONUS],
      [second.requestId, VISIT_GOLD, undefined],
    ]);
    expect(await noticesOf(referrer.userId, "referral_bonus")).toEqual([
      { shopId: w.shop.id, referralId: id, gold: BONUS },
    ]);
  });

  it("two approvals at once → one bonus pair: one request approved twice, two scan awards for the friend", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    await referral(w.shop, referrer, friend);
    const r = await request(friend);
    const both = await Promise.allSettled([approve(w.owner, r), approve(w.staff, r)]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const lost = both.find((x) => x.status === "rejected");
    expect(lost?.status === "rejected" && (lost.reason as AppError).message).toBe(ALREADY_DECIDED);
    expect(await referralRows(friend.id)).toHaveLength(1);
    expect(await referralRows(referrer.id)).toHaveLength(1);

    const [referrer2, friend2] = [await member(w.shop), await member(w.shop)];
    await referral(w.shop, referrer2, friend2);
    const card = await makeCustomerProfile(friend2.userId, {});
    const scan = (scope: ShopScope) =>
      transaction(scope, (tx) =>
        scanAward(scope, { member: { memberId: card.memberId }, idempotencyKey: newId() }, tx),
      );
    const scans = await Promise.allSettled([scan(w.owner), scan(w.staff)]);
    const paid = scans.map((x) =>
      x.status === "fulfilled" && x.value.outcome === "approved" ? x.value.referralGold : 0,
    );
    expect(paid.sort((a, b) => a - b)).toEqual([0, BONUS]);
    expect(await referralRows(friend2.id)).toHaveLength(1);
    expect(await referralRows(referrer2.id)).toHaveLength(1);
  });

  it("the referrer's 10th paid bonus this month pays; the 11th gives the referrer nothing and the friend still gets theirs", async () => {
    const w = await world();
    const referrer = await member(w.shop);
    // Last month's bonuses don't count toward this month's cap.
    await paidThisMonth(w, referrer, 3, new Date(Date.now() - 40 * 86_400_000));
    await paidThisMonth(w, referrer, REFERRER_MONTHLY_CAP - 1);
    const tenth = await member(w.shop);
    const eleventh = await member(w.shop);
    const id10 = await referral(w.shop, referrer, tenth);
    const id11 = await referral(w.shop, referrer, eleventh);

    expect((await visit(w.staff, tenth)).referralGold).toBe(BONUS);
    expect(await referralRow(id10)).toMatchObject({ referrerOutcome: "paid", referrerGold: BONUS });

    expect((await visit(w.staff, eleventh)).referralGold).toBe(BONUS);
    expect(await referralRow(id11)).toMatchObject({
      status: "rewarded",
      refereeGold: BONUS,
      referrerGold: 0,
      referrerOutcome: "cap",
    });
    expect(await referralRows(eleventh.id)).toHaveLength(1);
    expect(await referralRows(referrer.id)).toHaveLength(1);
    expect(await progressOf(referrer.id)).toEqual({ progress: BONUS, visits: 0 });
    // Only the paid one is announced to the referrer; the capped friend's notice still names their bonus.
    expect(await noticesOf(referrer.userId, "referral_bonus")).toEqual([
      { shopId: w.shop.id, referralId: id10, gold: BONUS },
    ]);
    expect(await noticesOf(eleventh.userId, "request_approved")).toEqual([
      expect.objectContaining({ referralGold: BONUS }),
    ]);
  });

  it("two friends of a referrer at 9 paid, approved at once → one more paid, the other capped", async () => {
    const w = await world();
    const referrer = await member(w.shop);
    await paidThisMonth(w, referrer, REFERRER_MONTHLY_CAP - 1);
    const [a, b] = [await member(w.shop), await member(w.shop)];
    const [ida, idb] = [await referral(w.shop, referrer, a), await referral(w.shop, referrer, b)];
    const [ra, rb] = [await request(a), await request(b)];
    await Promise.all([approve(w.owner, ra), approve(w.staff, rb)]);
    const outcomes = [
      (await referralRow(ida)).referrerOutcome,
      (await referralRow(idb)).referrerOutcome,
    ];
    expect(outcomes.sort()).toEqual(["cap", "paid"]);
    expect(await referralRows(referrer.id)).toHaveLength(1);
  });

  it("the setting in force at the approval applies: a changed bonus pays the new amount; referrals off → lapsed for good", async () => {
    const w = await world({ bonus: 100 });
    const referrer = await member(w.shop);
    const [f1, f2] = [await member(w.shop), await member(w.shop)];
    const [id1, id2] = [await referral(w.shop, referrer, f1), await referral(w.shop, referrer, f2)];
    await transaction(w.owner, (tx) =>
      saveReferralSettings(w.owner, { bonusGold: 40, baseBonusGold: "skip" }, tx),
    );
    expect((await visit(w.staff, f1)).referralGold).toBe(40);
    expect(await referralRow(id1)).toMatchObject({ refereeGold: 40, referrerGold: 40 });

    await transaction(w.owner, (tx) =>
      saveReferralSettings(w.owner, { bonusGold: null, baseBonusGold: "skip" }, tx),
    );
    const off = await visit(w.staff, f2);
    expect(off.referralGold).toBe(0);
    expect(await referralRow(id2)).toMatchObject({
      status: "lapsed",
      requestId: off.requestId,
      receiptId: null,
      refereeGold: null,
      referrerGold: null,
    });
    // Back on later: a lapsed referral stays closed.
    await transaction(w.owner, (tx) =>
      saveReferralSettings(w.owner, { bonusGold: 60, baseBonusGold: "skip" }, tx),
    );
    expect((await visit(w.staff, f2)).referralGold).toBe(0);
    expect(await referralRows(f2.id)).toEqual([]);
  });

  it("a referrer who left (or whose account is blocked) gets nothing; the friend still gets their bonus", async () => {
    const w = await world();
    const [gone, blocked] = [await member(w.shop), await member(w.shop)];
    const [f1, f2] = [await member(w.shop), await member(w.shop)];
    const [id1, id2] = [await referral(w.shop, gone, f1), await referral(w.shop, blocked, f2)];
    await db().update(memberships).set({ leftAt: new Date() }).where(eq(memberships.id, gone.id));
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.userId));

    expect((await visit(w.staff, f1)).referralGold).toBe(BONUS);
    expect((await visit(w.staff, f2)).referralGold).toBe(BONUS);
    for (const id of [id1, id2])
      expect(await referralRow(id)).toMatchObject({ referrerOutcome: "left", referrerGold: 0 });
    expect(await referralRows(gone.id)).toEqual([]);
    expect(await referralRows(blocked.id)).toEqual([]);
  });

  it("a referrer on the team who approves their friend's award gets nothing for it (no self-award); the friend does", async () => {
    const w = await world();
    const referrer = await member(w.shop);
    await makeStaff(w.shop.id, referrer.userId, "staff");
    const scope = mintShopScope({ userId: referrer.userId, shopId: w.shop.id, role: "staff" });
    const friend = await member(w.shop);
    const id = await referral(w.shop, referrer, friend);
    expect((await visit(scope, friend)).referralGold).toBe(BONUS);
    expect(await referralRow(id)).toMatchObject({ referrerOutcome: "approver", referrerGold: 0 });
    expect(await referralRows(referrer.id)).toEqual([]);
  });

  it("a referral still waiting for its device screen is left for the friend's next approval", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend, "pending");
    expect((await visit(w.staff, friend)).referralGold).toBe(0);
    expect((await referralRow(id)).status).toBe("pending");
    await db()
      .update(referrals)
      .set({ status: "eligible", screenedAt: new Date() })
      .where(eq(referrals.id, id));
    expect((await visit(w.staff, friend)).referralGold).toBe(BONUS);
    expect((await referralRow(id)).status).toBe("rewarded");
  });

  it("the friend's first request rejected, the second approved: the second qualifies", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    const first = await request(friend);
    await transaction(w.staff, (tx) =>
      rejectRequest(w.staff, { requestId: first, reason: "no_purchase" }, tx),
    );
    expect((await referralRow(id)).status).toBe("eligible");
    const second = await visit(w.staff, friend);
    expect(second.referralGold).toBe(BONUS);
    expect((await referralRow(id)).requestId).toBe(second.requestId);
  });

  it("a staff award routed to the owner pays at the owner's approval, not at the routing", async () => {
    const w = await world();
    await db().execute(
      sql`UPDATE shop_staff SET per_award_limit = 10 WHERE shop_id = ${w.shop.id}::uuid AND role = 'staff'`,
    );
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    const r = await request(friend);
    expect((await approve(w.staff, r)).outcome).toBe("awaiting_owner");
    expect((await referralRow(id)).status).toBe("eligible");
    const owned = await approve(w.owner, r);
    expect(owned.outcome === "approved" && owned.referralGold).toBe(BONUS);
  });

  it("a restricted shop approves and pays; a suspended one refuses the approval and both bonuses", async () => {
    const r = await world({ status: "restricted" });
    const [rr, rf] = [await member(r.shop), await member(r.shop)];
    const rid = await referral(r.shop, rr, rf);
    expect((await visit(r.staff, rf)).referralGold).toBe(BONUS);
    expect((await referralRow(rid)).status).toBe("rewarded");

    const s = await world({ status: "suspended" });
    const [sr, sf] = [await member(s.shop), await member(s.shop)];
    const sid = await referral(s.shop, sr, sf);
    const req = await request(sf);
    expect((await failure(() => approve(s.staff, req))).code).toBe("PLAN_RESTRICTED");
    expect((await referralRow(sid)).status).toBe("eligible");
    expect(await referralRows(sf.id)).toEqual([]);
    expect(await referralRows(sr.id)).toEqual([]);
  });

  it("a referrer's bonus that fills an ingot unlocks its reward like any award", async () => {
    const w = await world({ bonus: 1_000 });
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    await referral(w.shop, referrer, friend);
    await visit(w.staff, friend);
    const unlocked = await db()
      .select({ kind: rewards.kind, requestId: rewards.requestId })
      .from(rewards)
      .where(eq(rewards.membershipId, referrer.id));
    expect(unlocked).toEqual(expect.arrayContaining([{ kind: "main", requestId: null }]));
    const [row] = await db()
      .select({ ingots: memberships.ingotsCompleted, progress: memberships.progressGold })
      .from(memberships)
      .where(eq(memberships.id, referrer.id));
    expect(row).toEqual({ ingots: 1, progress: 0 });
  });
});

describe("[P3-11] the database walls on bonus rows", () => {
  it("the web role can't write a referral bonus row outside a rewarding approval, nor close a referral by hand", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    const insertBonus = () =>
      transaction(w.owner, (tx) =>
        tx.insert(ledgerEntries).values({
          shopId: w.shop.id,
          membershipId: referrer.id,
          type: "bonus_referral",
          points: BONUS,
          idempotencyKey: `${id}:referrer`,
          createdBy: w.owner.userId,
        }),
      );
    expect(await pgCode(insertBonus)).toBe("42501");
    const close = () =>
      transaction(w.owner, (tx) =>
        tx
          .update(referrals)
          .set({
            status: "rewarded",
            refereeGold: BONUS,
            referrerGold: BONUS,
            referrerOutcome: "paid",
            requestId: newId(),
            receiptId: newId(),
            decidedBy: w.owner.userId,
            decidedAt: sql`now()`,
          })
          .where(eq(referrals.id, id)),
      );
    expect(await pgCode(close)).toBe("42501");
    expect((await referralRow(id)).status).toBe("eligible");
  });
});

describe("[P3-11] reversal of the qualifying award, the full path, and the ledger", () => {
  it("reversing the qualifying award keeps both bonuses and flags the referral for review once", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    const first = await visit(w.staff, friend);
    await transaction(w.owner, (tx) =>
      reverseAward(w.owner, { receiptId: first.receiptId, reason: "mistake" }, tx),
    );
    expect(await referralRows(friend.id)).toHaveLength(1);
    expect(await referralRows(referrer.id)).toHaveLength(1);
    // The reversal takes back the visit's gold only: the friend keeps the bonus.
    expect((await progressOf(friend.id))?.progress).toBe(BONUS);

    const jobs = await db()
      .select({ payload: outbox.payload, scopeKind: outbox.scopeKind })
      .from(outbox)
      .where(and(eq(outbox.queue, "fraud"), eq(outbox.jobName, "referral-flag")));
    const mine = jobs.filter(
      (j) => (j.payload as { data: Record<string, unknown> }).data["referralId"] === id,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.scopeKind).toBe("shop");
    expect((mine[0]?.payload as { data: unknown }).data).toEqual({
      entity: "referral",
      referralId: id,
      rule: REFERRAL_FLAG_RULES.reversed,
    });
    const payload = {
      entity: "referral" as const,
      referralId: id,
      rule: REFERRAL_FLAG_RULES.reversed,
    };
    expect(await flagReferralJob(payload, w.owner)).toEqual({
      flagged: true,
      rule: REFERRAL_FLAG_RULES.reversed,
    });
    expect(await flagReferralJob(payload, w.owner)).toEqual({
      flagged: false,
      rule: REFERRAL_FLAG_RULES.reversed,
    });
    const flags = await db().select().from(fraudFlags).where(eq(fraudFlags.entityId, id));
    expect(flags).toHaveLength(1);
    expect(flags[0]?.details).toMatchObject({ referralId: id, receiptId: first.receiptId });
  });

  it("reversing a friend's later award (not the qualifying one) raises no referral flag", async () => {
    const w = await world();
    const [referrer, friend] = [await member(w.shop), await member(w.shop)];
    const id = await referral(w.shop, referrer, friend);
    await visit(w.staff, friend);
    const later = await visit(w.staff, friend);
    await transaction(w.owner, (tx) =>
      reverseAward(w.owner, { receiptId: later.receiptId, reason: "mistake" }, tx),
    );
    const jobs = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.queue, "fraud"), eq(outbox.jobName, "referral-flag")));
    expect(
      jobs.filter(
        (j) => (j.payload as { data: Record<string, unknown> }).data["referralId"] === id,
      ),
    ).toEqual([]);
  });

  it("share → friend joins with the code → screen → first approval pays both; the integrity check reads clean", async () => {
    const w = await world();
    const referrerUser = await makeUser();
    await makeCustomerProfile(referrerUser.id, {});
    const referrer = await makeMembership(referrerUser.id, w.shop.id);
    const referrerScope = mintCustomerScope({ userId: referrerUser.id });
    const code = await transaction(referrerScope, (tx) =>
      ownInviteCode(referrerScope, w.shop.id, tx),
    );
    if (!code) throw new Error("no code");

    const friendUser = await makeUser();
    const friendScope = mintCustomerScope({ userId: friendUser.id });
    await transaction(friendScope, (tx) =>
      joinShop(
        friendScope,
        {
          shopCode: w.shop.shopCode,
          marketingOptIn: false,
          consentVersion: MARKETING_CONSENT_VERSION,
          consentShopName: w.shop.tradingName ?? w.shop.name,
          phoneCountries: ["GB"],
          termsVersion: TERMS_OF_USE_VERSION,
          born: null,
          profile: { fullName: "Ria Shah", phone: "+447400123458", birthday: null, over13: true },
          referralCode: code,
        },
        tx,
      ),
    );
    const [friend] = await db()
      .select()
      .from(memberships)
      .where(and(eq(memberships.userId, friendUser.id), isNull(memberships.leftAt)));
    if (!friend) throw new Error("no membership");
    const [row] = await db()
      .select()
      .from(referrals)
      .where(eq(referrals.refereeMembershipId, friend.id));
    if (!row) throw new Error("not attributed");
    expect(await screenReferralJob({ referralId: row.id }, friendScope)).toEqual({
      referralId: row.id,
      verdict: "eligible",
    });

    const first = await visit(w.staff, friend);
    expect(first.referralGold).toBe(BONUS);
    // A reversal, a capped referral and a lapsed one beside it, then the nightly check.
    await transaction(w.owner, (tx) =>
      reverseAward(w.owner, { receiptId: first.receiptId, reason: "mistake" }, tx),
    );
    await visit(w.staff, friend);
    const capped = await member(w.shop);
    await paidThisMonth(w, referrer, REFERRER_MONTHLY_CAP - 1);
    await referral(w.shop, referrer, capped);
    await visit(w.staff, capped);
    const lapsedFriend = await member(w.shop);
    await referral(w.shop, referrer, lapsedFriend);
    await db()
      .update(referralSettings)
      .set({ bonusGold: null })
      .where(eq(referralSettings.shopId, w.shop.id));
    await visit(w.staff, lapsedFriend);

    const run = await runIntegrityCheck(JOBS);
    expect(run.skipped).toBe(false);
    const open = await db()
      .select({ check: integrityIssues.check, entityId: integrityIssues.entityId })
      .from(integrityIssues)
      .where(
        and(
          inArray(integrityIssues.entityId, [
            w.shop.id,
            referrer.id,
            friend.id,
            capped.id,
            lapsedFriend.id,
          ]),
          isNull(integrityIssues.resolvedAt),
        ),
      );
    expect(open).toEqual([]);
  });
});
