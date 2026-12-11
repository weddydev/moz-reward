import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { ukDayKey, ukWeekKey, windowEntityId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { addDays } from "@/lib/time";
import { mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  fraudAwardEvents,
  fraudCustomerDays,
  fraudFlags,
  fraudShopAwardDays,
  fraudStaffCustomerWeeks,
  ledgerEntries,
  memberships,
  pointRequests,
  receipts,
  referrals,
} from "@/server/db/schema";
import { checkAward } from "@/server/jobs/fraud-award-check";
import { type Alerter, createAlerter, type DeliveredAlert } from "@/server/ops/alerts";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";
import { approveRequest } from "@/server/services/approvals";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { clearOfUkMidnight } from "../support/uk-clock";

/**
 * [P4-08] the award rules on incremental aggregates (plan §2 rules 1–5 and 9, §5; C-98, C-101). The approval only
 * writes the `fraud:award-check` outbox row; the job (after commit) moves the counters once per receipt (replay marker
 * `fraud_award_events`), evaluates the rules at their bounds and records deduplicated flags, then raises one
 * `fraud.flag` alert per new flag (ids only) and stamps `alerted_at`. A failing job never touches the award.
 */

beforeAll(() => clearOfUkMidnight(), 3 * 60_000);

type World = Awaited<ReturnType<typeof world>>;

async function world() {
  const [shop, ownerUser, customerUser] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([makeStaff(shop.id, ownerUser.id, "owner"), makeProgramme(shop.id, 1_000)]);
  const member = await makeMembership(customerUser.id, shop.id);
  const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
  return { shop, member, owner, ownerUser, customerUser };
}

/** One approved award with its gold, UK day and ISO week (from the receipt's own time). */
async function award(w: Pick<World, "member">, amountPence = 450) {
  const { receiptId, requestId } = await approvedVisit(w.member, { amountPence });
  const [earn] = await db()
    .select({ points: ledgerEntries.points })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, `${requestId}:earn`));
  const [receipt] = await db()
    .select({ createdAt: receipts.createdAt })
    .from(receipts)
    .where(eq(receipts.id, receiptId));
  if (!earn || !receipt) throw new Error("award: no earn row or receipt");
  expect(earn.points).toBeGreaterThan(0);
  return {
    receiptId,
    requestId,
    gold: earn.points,
    day: ukDayKey(receipt.createdAt),
    week: ukWeekKey(receipt.createdAt),
  };
}

function capture(): { sent: DeliveredAlert[]; alerter: Alerter } {
  const sent: DeliveredAlert[] = [];
  const alerter = createAlerter({
    redis: limiterRedis,
    send: async (a) => {
      sent.push(a);
    },
    windowMs: 1,
    keyPrefix: `t-${newId()}`,
  });
  return { sent, alerter };
}

const quiet = (): { alerter: Alerter } => ({ alerter: capture().alerter });

const flagsOf = (rule: string, entityId: string) =>
  db()
    .select()
    .from(fraudFlags)
    .where(and(eq(fraudFlags.rule, rule), eq(fraudFlags.entityId, entityId)));

const receiptFlags = (receiptId: string) =>
  db()
    .select({ rule: fraudFlags.rule, severity: fraudFlags.severity })
    .from(fraudFlags)
    .where(and(eq(fraudFlags.entity, "receipt"), eq(fraudFlags.entityId, receiptId)));

const customerDay = async (userId: string, day: string) =>
  (
    await db()
      .select({ n: fraudCustomerDays.n })
      .from(fraudCustomerDays)
      .where(and(eq(fraudCustomerDays.userId, userId), eq(fraudCustomerDays.ukDay, day)))
  )[0]?.n ?? 0;

const staffWeek = async (staff: string, customer: string, shopId: string, week: string) =>
  (
    await db()
      .select({ n: fraudStaffCustomerWeeks.n })
      .from(fraudStaffCustomerWeeks)
      .where(
        and(
          eq(fraudStaffCustomerWeeks.staffUserId, staff),
          eq(fraudStaffCustomerWeeks.customerUserId, customer),
          eq(fraudStaffCustomerWeeks.shopId, shopId),
          eq(fraudStaffCustomerWeeks.weekStart, week),
        ),
      )
  )[0]?.n ?? 0;

const shopDays = (shopId: string) =>
  db()
    .select({
      ukDay: fraudShopAwardDays.ukDay,
      n: fraudShopAwardDays.n,
      sumGold: fraudShopAwardDays.sumGold,
    })
    .from(fraudShopAwardDays)
    .where(eq(fraudShopAwardDays.shopId, shopId))
    .orderBy(fraudShopAwardDays.ukDay);

const seedShopWindow = (shopId: string, day: string, n: number, sumGold: number) =>
  db()
    .insert(fraudShopAwardDays)
    .values({ shopId, ukDay: addDays(day, -1), n, sumGold });

describe("[P4-08] rule 1: award over 3× the shop average (previous 30 UK days + today)", () => {
  it("[P4-08] exactly 3× not flagged; 3× + 1 gold flagged medium; above 10× high; the award joins today's row", async () => {
    const w = await world();
    const a = await award(w);
    // 30 awards worth 10 × gold: the average is gold / 3, so this award is exactly 3×.
    await seedShopWindow(w.shop.id, a.day, 30, a.gold * 10);
    await checkAward(a, w.owner, quiet());
    expect(await flagsOf(FRAUD_RULES.awardOverShopAverage, a.receiptId)).toEqual([]);
    expect((await shopDays(w.shop.id)).at(-1)).toEqual({ ukDay: a.day, n: 1, sumGold: a.gold });

    const w2 = await world();
    const b = await award(w2);
    await seedShopWindow(w2.shop.id, b.day, 30, b.gold * 10 - 1);
    await checkAward(b, w2.owner, quiet());
    const [flag] = await flagsOf(FRAUD_RULES.awardOverShopAverage, b.receiptId);
    expect(flag).toMatchObject({
      entity: "receipt",
      severity: "medium",
      shopId: w2.shop.id,
      subjectUserId: w2.customerUser.id,
      details: { shopId: w2.shop.id, requestId: b.requestId, gold: b.gold, windowAwards: 30 },
    });

    const w3 = await world();
    const c = await award(w3);
    await seedShopWindow(w3.shop.id, c.day, 30, c.gold * 3 - 1);
    await checkAward(c, w3.owner, quiet());
    expect((await flagsOf(FRAUD_RULES.awardOverShopAverage, c.receiptId))[0]?.severity).toBe(
      "high",
    );
  });

  it("[P4-08] silent below the minimum sample (19 awards in the window), however large the award", async () => {
    const w = await world();
    const a = await award(w);
    await seedShopWindow(w.shop.id, a.day, 19, 1);
    await checkAward(a, w.owner, quiet());
    expect(await flagsOf(FRAUD_RULES.awardOverShopAverage, a.receiptId)).toEqual([]);
  });

  it("[P4-08] the baseline is the awarding shop's own (another shop's busy window doesn't count)", async () => {
    const w = await world();
    const other = await world();
    const a = await award(w);
    await seedShopWindow(other.shop.id, a.day, 30, 1);
    await checkAward(a, w.owner, quiet());
    expect(await flagsOf(FRAUD_RULES.awardOverShopAverage, a.receiptId)).toEqual([]);
  });
});

describe("[P4-08] rule 2: more than 10 awards to one customer in a UK day (all shops)", () => {
  it("[P4-08] the 10th award isn't flagged, the 11th is (medium), one flag per customer and day", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 9 });
    await checkAward(a, w.owner, quiet());
    expect(await customerDay(w.customerUser.id, a.day)).toBe(10);
    const entity = windowEntityId("customer_day", [w.customerUser.id, a.day]);
    expect(await flagsOf(FRAUD_RULES.customerDailyAwards, entity)).toEqual([]);

    const b = await award(w);
    await checkAward(b, w.owner, quiet());
    const flags = await flagsOf(FRAUD_RULES.customerDailyAwards, entity);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      entity: "customer_day",
      severity: "medium",
      subjectUserId: w.customerUser.id,
      details: { userId: w.customerUser.id, ukDay: a.day, awards: 11 },
    });
    // The 12th award the same day: counted, no second flag.
    const c = await award(w);
    await checkAward(c, w.owner, quiet());
    expect(await customerDay(w.customerUser.id, a.day)).toBe(12);
    expect(await flagsOf(FRAUD_RULES.customerDailyAwards, entity)).toHaveLength(1);
  });

  it("[P4-08] two jobs in parallel crossing 10: counts 10 and 11, exactly one flag", async () => {
    const w = await world();
    const a = await award(w);
    const b = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 9 });
    await Promise.all([checkAward(a, w.owner, quiet()), checkAward(b, w.owner, quiet())]);
    expect(await customerDay(w.customerUser.id, a.day)).toBe(11);
    const entity = windowEntityId("customer_day", [w.customerUser.id, a.day]);
    expect(await flagsOf(FRAUD_RULES.customerDailyAwards, entity)).toHaveLength(1);
  });
});

describe("[P4-08] rule 3: one team member awarding one customer more than 5 times in an ISO week", () => {
  it("[P4-08] 5 not flagged, the 6th flagged medium; above 10 high", async () => {
    const w = await world();
    const seedWeek = (week: string, n: number) =>
      db().insert(fraudStaffCustomerWeeks).values({
        staffUserId: w.ownerUser.id,
        customerUserId: w.customerUser.id,
        shopId: w.shop.id,
        weekStart: week,
        n,
      });
    const a = await award(w);
    await seedWeek(a.week, 4);
    await checkAward(a, w.owner, quiet());
    expect(await staffWeek(w.ownerUser.id, w.customerUser.id, w.shop.id, a.week)).toBe(5);
    const entity = windowEntityId("staff_customer_week", [
      w.ownerUser.id,
      w.customerUser.id,
      w.shop.id,
      a.week,
    ]);
    expect(await flagsOf(FRAUD_RULES.staffCustomerWeekly, entity)).toEqual([]);

    const b = await award(w);
    await checkAward(b, w.owner, quiet());
    expect(await flagsOf(FRAUD_RULES.staffCustomerWeekly, entity)).toEqual([
      expect.objectContaining({
        severity: "medium",
        staffUserId: w.ownerUser.id,
        subjectUserId: w.customerUser.id,
        shopId: w.shop.id,
        details: expect.objectContaining({
          awards: 6,
          weekStart: a.week,
          party: "approver",
        }) as Record<string, unknown>,
      }),
    ]);

    const w2 = await world();
    const c = await award(w2);
    await db().insert(fraudStaffCustomerWeeks).values({
      staffUserId: w2.ownerUser.id,
      customerUserId: w2.customerUser.id,
      shopId: w2.shop.id,
      weekStart: c.week,
      n: 10,
    });
    await checkAward(c, w2.owner, quiet());
    const high = windowEntityId("staff_customer_week", [
      w2.ownerUser.id,
      w2.customerUser.id,
      w2.shop.id,
      c.week,
    ]);
    expect((await flagsOf(FRAUD_RULES.staffCustomerWeekly, high))[0]?.severity).toBe("high");
  });
});

describe("[P4-08] rule 5 (C-98): an award to a member of the awarding shop's team", () => {
  it("[P4-08] the owner approving a staff member's own customer request is flagged high; a plain customer isn't", async () => {
    const w = await world();
    const plain = await award(w);
    await checkAward(plain, w.owner, quiet());
    expect(await receiptFlags(plain.receiptId)).toEqual([]);

    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff");
    const staffMember = await makeMembership(staffUser.id, w.shop.id);
    const a = await award({ member: staffMember });
    await checkAward(a, w.owner, quiet());
    expect(await flagsOf(FRAUD_RULES.awardToTeamMember, a.receiptId)).toEqual([
      expect.objectContaining({
        entity: "receipt",
        severity: "high",
        subjectUserId: staffUser.id,
        staffUserId: w.ownerUser.id,
        details: {
          shopId: w.shop.id,
          requestId: a.requestId,
          membershipId: staffMember.id,
          teamRole: "staff",
        },
      }),
    ]);
  });

  it("[P4-08] a staff member approving the owner's customer request is flagged (team role owner)", async () => {
    const w = await world();
    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff");
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    const ownerMember = await makeMembership(w.ownerUser.id, w.shop.id);
    const [request] = await db()
      .insert(pointRequests)
      .values({
        membershipId: ownerMember.id,
        userId: w.ownerUser.id,
        shopId: w.shop.id,
        idempotencyKey: newId(),
        requestedAt: new Date(Date.now() - 60_000),
      })
      .returning({ id: pointRequests.id });
    if (!request) throw new Error("no request");
    const result = await transaction(staff, (tx) =>
      approveRequest(staff, { requestId: request.id, amountPence: 450, items: null }, tx),
    );
    if (result.outcome !== "approved") throw new Error(`not approved: ${result.outcome}`);
    await checkAward({ receiptId: result.receiptId, requestId: request.id }, staff, quiet());
    expect(await flagsOf(FRAUD_RULES.awardToTeamMember, result.receiptId)).toEqual([
      expect.objectContaining({
        severity: "high",
        subjectUserId: w.ownerUser.id,
        staffUserId: staffUser.id,
        details: expect.objectContaining({ teamRole: "owner" }) as Record<string, unknown>,
      }),
    ]);
  });
});

describe("[P4-08] rule 9: more than 3 qualifying referrals for one referrer in a UK day", () => {
  /** A referrer's referral paid by `receiptId` (the job's trigger) plus `others` already rewarded today. */
  async function referralsFor(w: World, receiptId: string, requestId: string, others: number) {
    const referrerUser = await makeUser();
    const referrer = await makeMembership(referrerUser.id, w.shop.id);
    const rows: { referee: string; receiptId: string; requestId: string }[] = [];
    for (let i = 0; i < others; i++) {
      const referee = await makeMembership((await makeUser()).id, w.shop.id);
      const paid = await approvedVisit(referee);
      rows.push({ referee: referee.id, receiptId: paid.receiptId, requestId: paid.requestId });
    }
    rows.push({ referee: w.member.id, receiptId, requestId });
    await db()
      .insert(referrals)
      .values(
        rows.map((r) => ({
          shopId: w.shop.id,
          referrerMembershipId: referrer.id,
          refereeMembershipId: r.referee,
          status: "rewarded" as const,
          screenedAt: new Date(),
          receiptId: r.receiptId,
          requestId: r.requestId,
          decidedAt: new Date(),
          decidedBy: w.ownerUser.id,
          referrerOutcome: "paid" as const,
          refereeGold: 50,
          referrerGold: 50,
        })),
      );
    return { referrerUser, referrer };
  }

  it("[P4-08] the 3rd qualifying referral today isn't flagged, the 4th is (medium, one per referrer and day)", async () => {
    const w = await world();
    const a = await award(w);
    const three = await referralsFor(w, a.receiptId, a.requestId, 2);
    await checkAward(a, w.owner, quiet());
    const e3 = windowEntityId("referrer_day", [three.referrer.id, a.day]);
    expect(await flagsOf(FRAUD_RULES.referralVelocity, e3)).toEqual([]);

    const w2 = await world();
    const b = await award(w2);
    const four = await referralsFor(w2, b.receiptId, b.requestId, 3);
    await checkAward(b, w2.owner, quiet());
    const e4 = windowEntityId("referrer_day", [four.referrer.id, b.day]);
    expect(await flagsOf(FRAUD_RULES.referralVelocity, e4)).toEqual([
      expect.objectContaining({
        entity: "referrer_day",
        severity: "medium",
        subjectUserId: four.referrerUser.id,
        shopId: w2.shop.id,
        details: { userId: four.referrerUser.id, shopId: w2.shop.id, ukDay: b.day, qualified: 4 },
      }),
    ]);
  });
});

describe("[P4-08] aggregates: idempotent replay, never blocking, isolation", () => {
  it("[P4-08] the same award's job twice: counters, flags and audit rows unchanged by the replay", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    await checkAward(a, w.owner, quiet());
    const snapshot = async () => ({
      customer: await customerDay(w.customerUser.id, a.day),
      week: await staffWeek(w.ownerUser.id, w.customerUser.id, w.shop.id, a.week),
      shop: await shopDays(w.shop.id),
      flags: (
        await db()
          .select({ id: fraudFlags.id })
          .from(fraudFlags)
          .where(eq(fraudFlags.subjectUserId, w.customerUser.id))
      ).length,
      audits: (
        await db()
          .select({ id: auditLogs.id })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.action, "fraud_flag.raise"),
              sql`${auditLogs.meta} ->> 'shopId' = ${w.shop.id}`,
            ),
          )
      ).length,
    });
    const first = await snapshot();
    expect(first).toMatchObject({ customer: 11, week: 1, flags: 1, audits: 1 });
    await checkAward(a, w.owner, quiet());
    expect(await snapshot()).toEqual(first);
    expect(
      await db().select().from(fraudAwardEvents).where(eq(fraudAwardEvents.receiptId, a.receiptId)),
    ).toHaveLength(1);
  });

  it("[P4-08] a forced job error rolls back the job alone: the award stands, the retry counts it once", async () => {
    const w = await world();
    const a = await award(w);
    await db().execute(sql.raw("REVOKE INSERT, UPDATE ON fraud_customer_days FROM moz_worker"));
    try {
      await expect(checkAward(a, w.owner, quiet())).rejects.toThrow();
    } finally {
      await db().execute(sql.raw("GRANT INSERT, UPDATE ON fraud_customer_days TO moz_worker"));
    }
    // The award is untouched: approved request, receipt, earn row.
    const [request] = await db()
      .select({ status: pointRequests.status })
      .from(pointRequests)
      .where(eq(pointRequests.id, a.requestId));
    expect(request?.status).toBe("approved");
    expect(
      await db().select().from(ledgerEntries).where(eq(ledgerEntries.receiptId, a.receiptId)),
    ).not.toHaveLength(0);
    // Nothing of the failed run stayed (marker and counters in one transaction).
    expect(
      await db().select().from(fraudAwardEvents).where(eq(fraudAwardEvents.receiptId, a.receiptId)),
    ).toEqual([]);
    expect(await customerDay(w.customerUser.id, a.day)).toBe(0);
    await checkAward(a, w.owner, quiet());
    await checkAward(a, w.owner, quiet());
    expect(await customerDay(w.customerUser.id, a.day)).toBe(1);
  });

  it("[P4-08] the approval runs no rule: before the job, no counter moved", async () => {
    const w = await world();
    const a = await award(w);
    expect(await customerDay(w.customerUser.id, a.day)).toBe(0);
    expect(await shopDays(w.shop.id)).toEqual([]);
  });

  it("[P4-08] another shop's team scope sees no award: skipped, no counter, no flag", async () => {
    const w = await world();
    const other = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    expect(await checkAward(a, other.owner, quiet())).toEqual({
      receiptId: a.receiptId,
      skipped: "not-visible",
    });
    expect(await customerDay(w.customerUser.id, a.day)).toBe(10);
    expect(await shopDays(other.shop.id)).toEqual([]);
    expect(
      await db().select().from(fraudFlags).where(eq(fraudFlags.subjectUserId, w.customerUser.id)),
    ).toEqual([]);
  });

  it("[P4-08] an award reversed after its flag keeps the flag open and stays counted", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    await checkAward(a, w.owner, quiet());
    await db()
      .insert(ledgerEntries)
      .values({
        membershipId: w.member.id,
        shopId: w.shop.id,
        type: "reversal",
        points: -a.gold,
        receiptId: a.receiptId,
        idempotencyKey: `${a.receiptId}:reversal`,
      });
    await checkAward(a, w.owner, quiet());
    expect(await customerDay(w.customerUser.id, a.day)).toBe(11);
    const entity = windowEntityId("customer_day", [w.customerUser.id, a.day]);
    expect((await flagsOf(FRAUD_RULES.customerDailyAwards, entity))[0]?.status).toBe("open");
  });
});

describe("[P4-08] C-101: a new flag raises one fraud.flag alert (ids only)", () => {
  it("[P4-08] one alert per new flag with flag id, rule and severity; alerted_at stamped; a replay alerts nothing", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    const box = capture();
    await checkAward(a, w.owner, { alerter: box.alerter });
    const entity = windowEntityId("customer_day", [w.customerUser.id, a.day]);
    const [flag] = await flagsOf(FRAUD_RULES.customerDailyAwards, entity);
    expect(flag?.alertedAt).toBeInstanceOf(Date);
    expect(box.sent.map((s) => [s.kind, s.detail])).toEqual([
      [
        "fraud.flag",
        { flagId: flag?.id, rule: FRAUD_RULES.customerDailyAwards, severity: "medium" },
      ],
    ]);
    await checkAward(a, w.owner, { alerter: box.alerter });
    expect(box.sent).toHaveLength(1);
  });

  it("[P4-08] the alert fails once after commit: the job fails, the retry alerts once", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    const sent: DeliveredAlert[] = [];
    let fail = true;
    const alerter = createAlerter({
      redis: limiterRedis,
      windowMs: 1,
      keyPrefix: `t-${newId()}`,
      send: async (al) => {
        if (fail) throw new Error("provider down");
        sent.push(al);
      },
    });
    await expect(checkAward(a, w.owner, { alerter })).rejects.toThrow(/alert/);
    const entity = windowEntityId("customer_day", [w.customerUser.id, a.day]);
    expect((await flagsOf(FRAUD_RULES.customerDailyAwards, entity))[0]?.alertedAt).toBeNull();
    fail = false;
    await new Promise((r) => setTimeout(r, 5));
    await checkAward(a, w.owner, { alerter });
    expect(sent.map((s) => s.kind)).toEqual(["fraud.flag"]);
    expect((await flagsOf(FRAUD_RULES.customerDailyAwards, entity))[0]?.alertedAt).toBeInstanceOf(
      Date,
    );
    // Counters moved once across both runs.
    expect(await customerDay(w.customerUser.id, a.day)).toBe(11);
  });

  it("[P4-08] the alert names ids only: no names, emails or user ids in the alert detail", async () => {
    const w = await world();
    const a = await award(w);
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    const box = capture();
    await checkAward(a, w.owner, { alerter: box.alerter });
    const text = JSON.stringify(box.sent);
    for (const v of [w.customerUser.id, w.customerUser.email, w.ownerUser.id, w.shop.id]) {
      expect(text).not.toContain(v);
    }
  });
});

describe("[P4-08] cross-check: memberships untouched by the rules", () => {
  it("[P4-08] the job changes no membership, ledger or receipt row", async () => {
    const w = await world();
    const a = await award(w);
    const before = await db()
      .select()
      .from(memberships)
      .where(inArray(memberships.id, [w.member.id]));
    const ledgerBefore = await db()
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.receiptId, a.receiptId));
    await db().insert(fraudCustomerDays).values({ userId: w.customerUser.id, ukDay: a.day, n: 10 });
    await checkAward(a, w.owner, quiet());
    expect(
      await db()
        .select()
        .from(memberships)
        .where(inArray(memberships.id, [w.member.id])),
    ).toEqual(before);
    expect(
      await db().select().from(ledgerEntries).where(eq(ledgerEntries.receiptId, a.receiptId)),
    ).toEqual(ledgerBefore);
  });
});
