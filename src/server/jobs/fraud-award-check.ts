import "server-only";
import { ukDayKey, ukWeekKey, windowEntityId } from "@/lib/fraud/entity";
import {
  awardToTeamMember,
  FRAUD_LIMITS,
  FRAUD_RULES,
  overShopAverage,
  shopAverageRatio,
  sharedDevice,
  tooManyDailyAwards,
  tooManyDailyReferrals,
  tooManyWeeklyAwards,
} from "@/lib/fraud/rules";
import { addDays } from "@/lib/time";
import { sharedDeviceSignals } from "@/server/auth/device-signal";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  addShopAward,
  bumpCustomerDay,
  bumpStaffCustomerWeek,
  type FlagKey,
  markAwardProcessed,
  type NewFraudFlag,
  readAwardParties,
  readReferralVelocity,
  readShopAwardWindow,
  readTeamRole,
} from "@/server/repos/fraud";
import { alertFlags, type FraudJobDeps, recordFlags } from "./fraud-flags";

/** The rule's name in fraud_flags (the P4-08 monitor lists flags by rule). */
export const AWARD_SAME_DEVICE = FRAUD_RULES.awardSameDevice;

/** moz_worker: the marker, the counters and the flags of one award, in one transaction. */
const FLAG_SCOPE = systemScope("worker: count an award and record its fraud rule hits");

/** moz_worker's count of shared device keys (the definer returns counts only, migration p4_08_fraud). */
const DEVICE_SCOPE = systemScope(
  "worker: did the award's team member and customer share a device lately",
);

/** moz_worker: is the customer on the awarding shop's team; did the award pay a referral (ids and counts). */
const FACTS_SCOPE = systemScope(
  "worker: the team and referral facts behind an award's fraud rules",
);

type AwardParty = "approver" | "router";

export type AwardCheckResult =
  { receiptId: string; flagged: boolean } | { receiptId: string; skipped: "not-visible" };

/**
 * `fraud:award-check` (P1-12; P4-08 plan §2 rules 1–5 and 9, PRODUCT §16): the approval wrote this outbox row in its
 * own transaction, so the job runs only after the award committed and can never block or undo it (a failure retries,
 * then lands in the DLQ; the award stands).
 *
 * Runs under the approving team member's scope first, so it checks only an award that scope can still see (another
 * shop, a deactivated approver or a non-team scope ends the job without a retry). Then, as the worker:
 *  - **once per receipt** (replay marker `fraud_award_events`, same transaction as the counters): reads the shop's
 *    30-day baseline (rule 1, ≤ 31 rows), moves the customer's UK-day count (rule 2), each team member's ISO-week
 *    count for this customer at this shop (rule 3: the approver, and the staff member who routed it) and today's
 *    shop row, then evaluates the counting rules on the new values. A replay finds the marker and counts nothing.
 *  - **every run** (deduplicated flags make it safe): rule 4, a device key the team member and customer shared in 90
 *    days (C-102, `shared_device_signals`: counts only; in-shop-only matches are medium, S2); rule 5 (C-98), the
 *    customer is on the awarding shop's team; rule 9, the referral this receipt paid takes its referrer over 3
 *    qualifying referrals in the UK day.
 * New flags get one audit row each (ids only); after commit each raises one `fraud.flag` alert (C-101).
 */
export async function checkAward(
  ids: { receiptId: string; requestId: string },
  scope: TenantScope,
  deps: FraudJobDeps = {},
): Promise<AwardCheckResult> {
  const { receiptId } = ids;
  const parties = scope.kind === "shop" ? await readAwardParties(scope, ids) : null;
  if (!parties) {
    log().info(
      { receiptId, scope: scope.kind },
      "award check skipped: not visible to its producer",
    );
    return { receiptId, skipped: "not-visible" };
  }
  const ukDay = ukDayKey(parties.awardedAt);
  const weekStart = ukWeekKey(parties.awardedAt);
  const base = {
    shopId: parties.shopId,
    requestId: parties.requestId,
  };

  // A routed award has two team members behind it: the one who routed it (the likely colluder) and the owner.
  const team: { party: AwardParty; userId: string }[] = [
    { party: "approver", userId: parties.approverId },
  ];
  if (parties.routerId && parties.routerId !== parties.approverId) {
    team.push({ party: "router", userId: parties.routerId });
  }

  // Rule 4: shared device keys (counts only).
  const deviceHits: { party: AwardParty; matches: number; outsideShop: number }[] = [];
  for (const { party, userId } of team) {
    const { shared, outsideShop } = await sharedDeviceSignals(
      DEVICE_SCOPE,
      userId,
      parties.customerId,
    );
    if (sharedDevice({ shared })) deviceHits.push({ party, matches: shared, outsideShop });
  }
  // Rule 5 (C-98) and rule 9: facts that don't count, read every run.
  const teamRole = await readTeamRole(FACTS_SCOPE, parties.shopId, parties.customerId);
  const referral = await readReferralVelocity(FACTS_SCOPE, receiptId, ukDay);

  const steady: NewFraudFlag[] = [];
  if (deviceHits.length > 0) {
    steady.push({
      rule: FRAUD_RULES.awardSameDevice,
      entity: "receipt",
      entityId: receiptId,
      details: {
        ...base,
        membershipId: parties.membershipId,
        // The device key in use: browser family + IP hash, or the fingerprint + IP hash once switched on (H1).
        signal: env().FRAUD_DEVICE_FINGERPRINT === "on" ? "fp+ip" : "browser+ip",
        party: deviceHits.map((h) => h.party).join("+"),
        matches: deviceHits.reduce((n, h) => n + h.matches, 0),
        outsideShop: deviceHits.reduce((n, h) => n + h.outsideShop, 0),
      },
    });
  }
  if (awardToTeamMember({ customerOnTeam: teamRole !== null }) && teamRole !== null) {
    steady.push({
      rule: FRAUD_RULES.awardToTeamMember,
      entity: "receipt",
      entityId: receiptId,
      details: { ...base, membershipId: parties.membershipId, teamRole },
    });
  }
  const referrerDay = referral
    ? windowEntityId("referrer_day", [referral.referrerMembershipId, ukDay])
    : null;
  if (referral && referrerDay && tooManyDailyReferrals(referral.qualified)) {
    steady.push({
      rule: FRAUD_RULES.referralVelocity,
      entity: "referrer_day",
      entityId: referrerDay,
      details: {
        userId: referral.referrerUserId,
        shopId: parties.shopId,
        ukDay,
        qualified: referral.qualified,
      },
    });
  }

  const customerDay = windowEntityId("customer_day", [parties.customerId, ukDay]);
  const staffWeek = (staffUserId: string) =>
    windowEntityId("staff_customer_week", [
      staffUserId,
      parties.customerId,
      parties.shopId,
      weekStart,
    ]);

  const created = await transaction(FLAG_SCOPE, async (tx) => {
    const flags = [...steady];
    if (await markAwardProcessed(FLAG_SCOPE, receiptId, tx)) {
      // Rule 1: the baseline before this award (previous 30 UK days + today so far), then this award joins it.
      const window = await readShopAwardWindow(
        FLAG_SCOPE,
        parties.shopId,
        addDays(ukDay, -FRAUD_LIMITS.shopAverageWindowDays),
        ukDay,
        tx,
      );
      await addShopAward(FLAG_SCOPE, { shopId: parties.shopId, ukDay, gold: parties.gold }, tx);
      const average = {
        gold: parties.gold,
        windowAwards: window.awards,
        windowGold: window.gold,
      };
      if (overShopAverage(average)) {
        const ratio = shopAverageRatio(average);
        flags.push({
          rule: FRAUD_RULES.awardOverShopAverage,
          entity: "receipt",
          entityId: receiptId,
          details: { ...base, ...average, ...(ratio === null ? {} : { ratio }) },
        });
      }
      // Rule 2: across all shops.
      const awardsToday = await bumpCustomerDay(
        FLAG_SCOPE,
        { userId: parties.customerId, ukDay },
        tx,
      );
      if (tooManyDailyAwards(awardsToday)) {
        flags.push({
          rule: FRAUD_RULES.customerDailyAwards,
          entity: "customer_day",
          entityId: customerDay,
          details: { userId: parties.customerId, ...base, ukDay, awards: awardsToday },
        });
      }
      // Rule 3: each team member behind the award.
      for (const { party, userId } of team) {
        const awards = await bumpStaffCustomerWeek(
          FLAG_SCOPE,
          {
            staffUserId: userId,
            customerUserId: parties.customerId,
            shopId: parties.shopId,
            weekStart,
          },
          tx,
        );
        if (tooManyWeeklyAwards(awards)) {
          flags.push({
            rule: FRAUD_RULES.staffCustomerWeekly,
            entity: "staff_customer_week",
            entityId: staffWeek(userId),
            details: {
              staffUserId: userId,
              userId: parties.customerId,
              ...base,
              weekStart,
              awards,
              party,
            },
          });
        }
      }
    }
    return recordFlags(
      FLAG_SCOPE,
      flags,
      {
        audit: (flag) => ({
          action: "fraud_flag.raise",
          entity: "receipt",
          entityId: receiptId,
          meta: {
            rule: flag.rule,
            shopId: parties.shopId,
            ...(typeof flag.details.party === "string" ? { party: flag.details.party } : {}),
          },
        }),
      },
      tx,
    );
  });

  // Every flag this award may have raised, this run or an earlier one whose alert didn't go out (C-101).
  const keys: FlagKey[] = [
    ...[
      FRAUD_RULES.awardSameDevice,
      FRAUD_RULES.awardToTeamMember,
      FRAUD_RULES.awardOverShopAverage,
    ].map((rule) => ({ rule, entity: "receipt" as const, entityId: receiptId })),
    { rule: FRAUD_RULES.customerDailyAwards, entity: "customer_day", entityId: customerDay },
    ...team.map(({ userId }) => ({
      rule: FRAUD_RULES.staffCustomerWeekly,
      entity: "staff_customer_week" as const,
      entityId: staffWeek(userId),
    })),
    ...(referrerDay
      ? [
          {
            rule: FRAUD_RULES.referralVelocity,
            entity: "referrer_day" as const,
            entityId: referrerDay,
          },
        ]
      : []),
  ];
  await alertFlags(FLAG_SCOPE, keys, deps);

  if (created.length > 0) {
    log().warn(
      { receiptId, shopId: parties.shopId, rules: created.map((f) => f.rule) },
      "fraud flag: award rule hit",
    );
  }
  return { receiptId, flagged: steady.length > 0 || created.length > 0 };
}
