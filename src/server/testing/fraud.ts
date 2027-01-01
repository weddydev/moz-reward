import "server-only";
import { eq } from "drizzle-orm";
import { londonDay } from "@/lib/format-date";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { newId } from "@/lib/id";
import { testOwnerDb as db } from "@/server/db/client";
import { fraudFlags, gameSessions } from "@/server/db/schema";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "./factories";
import { approvedVisit } from "./visits";

/**
 * P4-08 step G test hooks (APP_ENV=test, behind the test-API walls): a shop with one customer's real approved
 * visit and scored games, and five open-or-failed fraud flags about them as the rule jobs record them (a receipt
 * flag to reverse, a staff flag, a game flag to void, and two `action_failed` ones: a game flag whose void failed and a
 * staff flag whose message to the shop never went). Written as
 * the table owner, so the flag guard's per-role transitions don't apply to the seeding itself; every admin action
 * still goes through the real actions and services, and the worker's step runs the real job in its own worker
 * process (tests/e2e/support/fraud-flag-job-run.ts).
 */

type Insert = typeof fraudFlags.$inferInsert;

async function flag(row: Insert): Promise<string> {
  const [made] = await db().insert(fraudFlags).values(row).returning({ id: fraudFlags.id });
  if (!made) throw new Error("seedFraudFlags: no flag");
  return made.id;
}

async function scoredGame(userId: string, shopId: string, membershipId: string): Promise<string> {
  const [row] = await db()
    .insert(gameSessions)
    .values({
      userId,
      shopId,
      membershipId,
      ukDay: "2000-01-01",
      weekStart: "2000-01-01",
      status: "scored",
      submittedAt: new Date(),
      score: 31,
      gameMs: 31 * 400 + 400,
      drops: [400],
      perfects: 30,
      payloadHash: Buffer.alloc(32, 2),
    })
    .returning({ id: gameSessions.id });
  if (!row) throw new Error("seedFraudFlags: no game session");
  return row.id;
}

export type FraudSeed = {
  shopId: string;
  shopName: string;
  receiptNumber: number;
  flags: { receipt: string; staff: string; game: string; failed: string; failedContact: string };
};

/** The shop, the customer's approved visit and games, and the five flags (see the file comment). */
export async function seedFraudFlags(input: {
  customerUserId: string;
  shopName: string;
}): Promise<FraudSeed> {
  const shop = await makeShop({ name: input.shopName });
  const owner = await makeUser();
  const staffer = await makeUser();
  await Promise.all([
    makeStaff(shop.id, owner.id, "owner"),
    makeStaff(shop.id, staffer.id, "staff"),
    makeProgramme(shop.id, 1_000),
  ]);
  await makeCustomerProfile(input.customerUserId).catch(() => undefined);
  const member = await makeMembership(input.customerUserId, shop.id);
  const visit = await approvedVisit(member, { amountPence: 450, seen: true });
  const [voidable, failedGame] = [
    await scoredGame(input.customerUserId, shop.id, member.id),
    await scoredGame(input.customerUserId, shop.id, member.id),
  ];
  const ukDay = londonDay(new Date());
  const common = { shopId: shop.id, subjectUserId: input.customerUserId };
  const receipt = await flag({
    ...common,
    rule: FRAUD_RULES.awardOverShopAverage,
    entity: "receipt",
    entityId: visit.receiptId,
    severity: "high",
    details: {
      shopId: shop.id,
      requestId: visit.requestId,
      gold: visit.gold,
      windowAwards: 40,
      windowGold: 40 * Math.max(1, Math.round(visit.gold / 8)),
      ratio: 8,
    },
  });
  const staff = await flag({
    ...common,
    staffUserId: staffer.id,
    rule: FRAUD_RULES.staffCustomerWeekly,
    entity: "staff_customer_week",
    entityId: newId(),
    severity: "medium",
    details: {
      staffUserId: staffer.id,
      userId: input.customerUserId,
      shopId: shop.id,
      requestId: visit.requestId,
      weekStart: ukDay,
      awards: 6,
      party: "approver",
    },
  });
  const game = await flag({
    ...common,
    rule: FRAUD_RULES.gameScorePattern,
    entity: "game_player_day",
    entityId: newId(),
    severity: "low",
    details: {
      userId: input.customerUserId,
      ukDay,
      sessionId: voidable,
      perfects: 30,
      drops: 31,
      score: 31,
    },
  });
  const failed = await flag({
    ...common,
    rule: FRAUD_RULES.gameScoreImplausible,
    entity: "game_player_day",
    entityId: newId(),
    severity: "medium",
    status: "confirmed",
    resolution: "void_requested",
    details: {
      userId: input.customerUserId,
      ukDay,
      reason: "too_fast",
      score: 31,
      gameMs: 2_500,
      drops: 31,
      sessionId: failedGame,
    },
  });
  // The insert fill clears `failed_resolution` (only the worker's dead letter records it); as the table owner, set
  // what that dead letter leaves: the void failed.
  await db()
    .update(fraudFlags)
    .set({ resolution: "action_failed", failedResolution: "void_requested" })
    .where(eq(fraudFlags.id, failed));
  // The same for a message whose notice never went (confirmed, so the open list keeps its three flags).
  const failedContact = await flag({
    ...common,
    staffUserId: staffer.id,
    rule: FRAUD_RULES.staffCustomerWeekly,
    entity: "staff_customer_week",
    entityId: newId(),
    severity: "medium",
    status: "confirmed",
    resolution: "shop_contacted",
    contactMessage: "Please check last week's receipts.",
    details: {
      staffUserId: staffer.id,
      userId: input.customerUserId,
      shopId: shop.id,
      requestId: visit.requestId,
      weekStart: ukDay,
      awards: 7,
      party: "approver",
    },
  });
  await db()
    .update(fraudFlags)
    .set({ resolution: "action_failed", failedResolution: "shop_contacted" })
    .where(eq(fraudFlags.id, failedContact));
  return {
    shopId: shop.id,
    shopName: input.shopName,
    receiptNumber: visit.receiptNumber,
    flags: { receipt, staff, game, failed, failedContact },
  };
}
