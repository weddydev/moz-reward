import "server-only";
import { sql } from "drizzle-orm";
import { parseFlagEvidence } from "@/lib/fraud/details";
import { playerDayId, windowEntityId } from "@/lib/fraud/entity";
import { FRAUD_RULES } from "@/lib/fraud/rules";
import { flagSeverity } from "@/lib/fraud/severity";
import { DEMO_BREW_SHOP_ID } from "@/server/demo-ids";
import { fraudFlags } from "./schema";
import type { SeedTx } from "./demo-engagement";

/**
 * P4-08 demo data: one fraud flag per rule at Brew & Bloom (plan §7 "Seed"; acceptance "seed triggers at least one flag
 * per rule"), so the monitor's list, filters and detail have something to show on staging and in local work. Written
 * only by the demo seed (`runDemoSeed`, behind `assertDemoSeedRuns`: local, test and staging, never production or the
 * web process). Fixed entity ids, so a re-run adds nothing; each passes its rule's allow-list and gets the severity the
 * jobs would give it; already alerted (no `fraud.flag` email for demo data); a few are closed for the status tabs.
 * The receipts, requests and memberships they name are made-up ids (a flag keeps ids only; the screens show them as
 * not found): an award flag to reverse end to end is made by the E2E through the real approval.
 */
const CUSTOMER = "0199d3e0-0000-7000-8000-000000000001";
const STAFF = "0199d3e0-0000-7000-8000-000000000002";
const BREW = DEMO_BREW_SHOP_ID;
const id = (n: number): string =>
  `0199d3e0-0000-7000-8000-0000000f${n.toString(16).padStart(4, "0")}`;

type DemoFlag = {
  rule: string;
  entity: string;
  entityId: string;
  details: Record<string, string | number>;
  status?: "dismissed" | "confirmed";
};

export const DEMO_FRAUD_FLAGS: readonly DemoFlag[] = [
  {
    rule: FRAUD_RULES.awardOverShopAverage,
    entity: "receipt",
    entityId: id(1),
    details: {
      shopId: BREW,
      requestId: id(0x11),
      gold: 1_200,
      windowAwards: 240,
      windowGold: 36_000,
      ratio: 8,
    },
  },
  {
    rule: FRAUD_RULES.customerDailyAwards,
    entity: "customer_day",
    entityId: windowEntityId("customer_day", [CUSTOMER, "2026-12-01"]),
    details: {
      userId: CUSTOMER,
      shopId: BREW,
      requestId: id(0x12),
      ukDay: "2026-12-01",
      awards: 11,
    },
  },
  {
    rule: FRAUD_RULES.staffCustomerWeekly,
    entity: "staff_customer_week",
    entityId: windowEntityId("staff_customer_week", [STAFF, CUSTOMER, BREW, "2026-11-30"]),
    details: {
      staffUserId: STAFF,
      userId: CUSTOMER,
      shopId: BREW,
      requestId: id(0x13),
      weekStart: "2026-11-30",
      awards: 12,
      party: "approver",
    },
  },
  {
    rule: FRAUD_RULES.awardSameDevice,
    entity: "receipt",
    entityId: id(2),
    details: {
      shopId: BREW,
      requestId: id(0x14),
      membershipId: id(0x21),
      signal: "browser+ip",
      party: "approver",
      matches: 1,
      outsideShop: 1,
    },
  },
  {
    rule: FRAUD_RULES.awardToTeamMember,
    entity: "receipt",
    entityId: id(3),
    details: { shopId: BREW, requestId: id(0x15), membershipId: id(0x22), teamRole: "staff" },
  },
  {
    rule: FRAUD_RULES.deviceManyAccounts,
    entity: "device_month",
    entityId: windowEntityId("device_month", ["browser", "demo", "demo", "2026-12"]),
    details: { keyKind: "browser", accounts: 5, ukMonth: "2026-12" },
  },
  {
    rule: FRAUD_RULES.deviceSignalCap,
    entity: "user_day",
    entityId: windowEntityId("user_day", [CUSTOMER, "2026-12-02"]),
    details: { userId: CUSTOMER, ukDay: "2026-12-02", rows: 50 },
    status: "dismissed",
  },
  {
    rule: FRAUD_RULES.gameScoreImplausible,
    entity: "game_player_day",
    entityId: playerDayId(CUSTOMER, "2026-12-03"),
    details: {
      userId: CUSTOMER,
      ukDay: "2026-12-03",
      reason: "seed_mismatch",
      score: 40,
      gameMs: 30_000,
      drops: 41,
    },
  },
  {
    rule: FRAUD_RULES.gameScorePattern,
    entity: "game_player_day",
    entityId: playerDayId(CUSTOMER, "2026-12-04"),
    details: {
      userId: CUSTOMER,
      ukDay: "2026-12-04",
      sessionId: id(0x31),
      perfects: 30,
      drops: 32,
      score: 31,
    },
  },
  {
    rule: FRAUD_RULES.referralUnknownCode,
    entity: "membership",
    entityId: id(0x41),
    details: { shopId: BREW, membershipId: id(0x41) },
  },
  {
    rule: FRAUD_RULES.referralOtherShop,
    entity: "membership",
    entityId: id(0x42),
    details: { shopId: BREW, membershipId: id(0x42) },
  },
  {
    rule: FRAUD_RULES.referralSelf,
    entity: "membership",
    entityId: id(0x43),
    details: { shopId: BREW, membershipId: id(0x43) },
  },
  {
    rule: FRAUD_RULES.referralSameDevice,
    entity: "referral",
    entityId: id(0x44),
    details: { shopId: BREW, referralId: id(0x44), signal: "ip+ua", matches: 1 },
    status: "confirmed",
  },
  {
    rule: FRAUD_RULES.referralAwardReversed,
    entity: "referral",
    entityId: id(0x45),
    details: { shopId: BREW, referralId: id(0x45), receiptId: id(4) },
  },
  {
    rule: FRAUD_RULES.referralVelocity,
    entity: "referrer_day",
    entityId: windowEntityId("referrer_day", [id(0x46), "2026-12-05"]),
    details: { userId: CUSTOMER, shopId: BREW, ukDay: "2026-12-05", qualified: 4 },
  },
  {
    rule: FRAUD_RULES.requestFarFromShop,
    entity: "request",
    entityId: id(0x16),
    details: { shopId: BREW, requestId: id(0x16), distanceKm: 12.4 },
  },
];

/** Inserts the demo flags that are missing (the unique `(rule, entity, entity_id)` keeps a re-run a no-op). */
export async function seedFraudFlags(tx: SeedTx): Promise<number> {
  const rows = await tx
    .insert(fraudFlags)
    .values(
      DEMO_FRAUD_FLAGS.map((f) => {
        const evidence = parseFlagEvidence(f.rule, f.details);
        return {
          rule: f.rule,
          entity: f.entity,
          entityId: f.entityId,
          details: evidence.details as Record<string, string | number>,
          severity: flagSeverity(evidence),
          status: f.status ?? ("open" as const),
          alertedAt: sql`now()`,
        };
      }),
    )
    .onConflictDoNothing({ target: [fraudFlags.rule, fraudFlags.entity, fraudFlags.entityId] })
    .returning({ id: fraudFlags.id });
  return rows.length;
}
