import "server-only";
import { points } from "@/lib/brand";
import { newId } from "@/lib/id";
import { applyAward, bonusAward, type MemberState } from "@/lib/loyalty/engine";
import type { ProgrammeVersion } from "@/lib/loyalty/programme";
import {
  type AttributionOutcome,
  attributionFlag,
  isReferralBonus,
  normaliseReferralCode,
  REFERRAL_BONUS_INVALID,
  referralBonus,
  referralCapWindow,
  type ReferrerOutcome,
  referrerOutcome,
} from "@/lib/referrals";
import type { CustomerScope, ShopReadScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { notify } from "@/server/notifications/notify";
import { publishRealtime } from "@/server/realtime/publish";
import {
  insertLedgerRows,
  insertRewards,
  lockTeamMembership,
  memberAccountOpen,
  type NewReward,
  type TeamMembership,
  updateMembershipLoyalty,
} from "@/server/repos/approvals";
import {
  attributeOwnMembership,
  closeReferral,
  countPaidReferrerBonuses,
  lockRefereeReferral,
  lockReferralSetting,
  ownReferralCode,
  readReferralBonus,
  referralQualifiedBy,
  upsertReferralBonus,
} from "@/server/repos/referrals";
import { audit } from "@/server/services/audit";
import { assertPlanAllows } from "@/server/services/plan-guard";

/**
 * Refer a friend (P3-11; PRODUCT §4, §10; plan docs/plans/P3-11.md). The join calls `attributeAtJoin` in its own
 * transaction for a membership it has just created; the member's invite card calls `ownInviteCode`; the owner sets
 * the bonus (`saveReferralSettings`); the approval of the friend's request pays it (`planReferralBonus` then
 * `payReferralBonus`, inside `decide()`'s transaction); a reversal of the qualifying award flags it.
 */

/**
 * The friend's join carried a code (`?ref=` on the shop's landing page). Only a first join reaches here (the caller
 * passes the membership it created; a rejoin never does: C-72), and the database checks it again. Attributed → the
 * worker screens the pair for a shared device; an unknown code, another shop's code or the member's own code → a
 * fraud flag, and the join goes on exactly as without a code (nothing tells the caller which case it was).
 */
export async function attributeAtJoin(
  scope: CustomerScope,
  input: { code: string; membershipId: string },
  tx: Transaction,
): Promise<AttributionOutcome> {
  const code = normaliseReferralCode(input.code);
  const referralId = newId();
  const outcome: AttributionOutcome = code
    ? await attributeOwnMembership(
        scope,
        { referralId, code, membershipId: input.membershipId },
        tx,
      )
    : "unknown";
  if (outcome === "attributed") {
    await writeOutbox(scope, tx, "fraud", "referral-screen", { referralId });
  }
  const rule = attributionFlag(outcome);
  if (rule) {
    await writeOutbox(scope, tx, "fraud", "referral-flag", {
      entity: "membership",
      membershipId: input.membershipId,
      rule,
    });
  }
  return outcome;
}

/** The caller's invite code for a shop they're a current member of (created on first use), or null. */
export function ownInviteCode(
  scope: CustomerScope,
  shopId: string,
  tx: Transaction,
): Promise<string | null> {
  return ownReferralCode(scope, shopId, tx);
}

export { REFERRAL_BONUS_INVALID };

export type ReferralSettings = { bonusGold: number | null };

/** A save opened on a value that has since changed (another tab or owner; P3-D close QA Q4). */
export const REFERRAL_SETTINGS_CHANGED =
  "The referral bonus was changed since you opened this page. Refresh to see it, then try again.";

/** The shop's referral setting as its team (or an admin viewing as the shop) reads it. */
export async function readReferralSettings(scope: ShopReadScope): Promise<ReferralSettings> {
  return { bonusGold: await readReferralBonus(scope, scope.shopId) };
}

/**
 * The owner sets the bonus each side gets (1–1000 gold) or turns referrals off (null). Owner only, read-only while
 * the shop is restricted, suspended or closed (P2-10 `dashboard-edit`). Takes the setting's lock exclusive, so an
 * approval reading the old value finishes first and the next one reads the new value (the rule in force at the
 * approval applies; a referral already paid or lapsed never changes). `baseBonusGold` is the value the form was
 * opened on (the action always sends it): a save over a value that has changed since is a CONFLICT and writes nothing,
 * so a second tab can't silently undo the first (QA Q4); the compare runs under the same lock. A caller with no form
 * behind it says `"skip"` out loud, so no caller drops the check by leaving a field out (P3-14 security review L2).
 */
export async function saveReferralSettings(
  scope: ShopScope,
  input: { bonusGold: number | null; baseBonusGold: number | null | "skip" },
  tx: Transaction,
  now: Date = new Date(),
): Promise<ReferralSettings> {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
  const bonusGold = input.bonusGold;
  if (bonusGold !== null && !isReferralBonus(bonusGold))
    throw new AppError("VALIDATION", REFERRAL_BONUS_INVALID, {
      bonusGold: [REFERRAL_BONUS_INVALID],
    });
  await assertPlanAllows(scope, tx, "dashboard-edit", now);
  await lockReferralSetting(scope, "save", tx);
  if (
    input.baseBonusGold !== "skip" &&
    (await readReferralBonus(scope, scope.shopId, tx)) !== input.baseBonusGold
  )
    throw new AppError("CONFLICT", REFERRAL_SETTINGS_CHANGED);
  const { previous } = await upsertReferralBonus(scope, bonusGold, tx);
  if (previous !== bonusGold)
    await audit(tx, {
      actor: scope,
      action: "referral_settings.save",
      entity: "shop",
      entityId: scope.shopId,
      meta: { bonusGold, previous },
    });
  return { bonusGold };
}

/** What the approval of the friend's request does with their referral (decided before any write). */
export type ReferralPlan =
  | { referralId: string; status: "lapsed" }
  | {
      referralId: string;
      status: "rewarded";
      refereeGold: number;
      referrerGold: number;
      referrerOutcome: ReferrerOutcome;
      /** The referrer's locked membership (state for their bonus-only award), when they are paid. */
      referrer: TeamMembership | null;
    };

/**
 * Inside the approval of a request of `refereeMembershipId` (whose membership the caller holds locked): the friend's
 * referral, locked, and what this approval does with it. Null when there is none, or it isn't `eligible` (still
 * waiting for the device screen: left for a later approval; rejected; already paid or lapsed: final). The setting is
 * read under its shared lock (the one in force now); the referrer's membership is locked next (edges point from an
 * older member to a newer one, so approvals never lock in a cycle) before the cap is counted, so two approvals for
 * two friends of one referrer count each other.
 */
export async function planReferralBonus(
  scope: ShopScope,
  input: { refereeMembershipId: string; now: Date },
  tx: Transaction,
): Promise<ReferralPlan | null> {
  const referral = await lockRefereeReferral(scope, input.refereeMembershipId, tx);
  if (referral?.status !== "eligible") return null;
  await lockReferralSetting(scope, "approval", tx);
  const bonusGold = await readReferralBonus(scope, scope.shopId, tx);
  if (bonusGold === null) return { referralId: referral.id, status: "lapsed" };
  const referrer = await lockTeamMembership(scope, referral.referrerMembershipId, tx);
  const referrerActive =
    !!referrer && referrer.leftAt === null && (await memberAccountOpen(scope, referrer.userId, tx));
  const referrerIsApprover = referrer?.userId === scope.userId;
  const paidThisMonth =
    referrerActive && !referrerIsApprover
      ? await countPaidReferrerBonuses(
          scope,
          referral.referrerMembershipId,
          referralCapWindow(input.now).from,
          tx,
        )
      : 0;
  const outcome = referrerOutcome({ referrerActive, referrerIsApprover, paidThisMonth });
  const bonus = referralBonus(bonusGold, outcome);
  if (bonus.status === "lapsed") return { referralId: referral.id, status: "lapsed" };
  return {
    referralId: referral.id,
    status: "rewarded",
    refereeGold: bonus.refereeGold,
    referrerGold: bonus.referrerGold,
    referrerOutcome: outcome,
    referrer: bonus.referrerGold > 0 ? referrer : null,
  };
}

const stateOf = (m: TeamMembership): MemberState => ({
  progress: points(m.progressGold),
  ingotsCompleted: m.ingotsCompleted,
  ingotStartedAt: m.ingotStartedAt ?? m.joinedAt,
  milestonesReached: m.milestonesReached,
  shortfall: points(m.goldShortfall),
  tier: m.tier,
  streak: { weeks: m.streakWeeks, lastWeekStart: m.streakLastWeekStart },
});

/**
 * Carries out the plan, after the request's approval and its earn rows (the guards check both): closes the referral,
 * writes the friend's bonus row (with the request and receipt: one award with the visit, which the caller already
 * counted in the friend's new state), and the referrer's bonus-only award (its own row, their state, any reward it
 * unlocks). Returns the referrer's unlocked reward ids.
 */
export async function payReferralBonus(
  scope: ShopScope,
  plan: ReferralPlan,
  input: {
    refereeMembershipId: string;
    requestId: string;
    receiptId: string;
    versions: readonly ProgrammeVersion[];
    now: Date;
  },
  tx: Transaction,
): Promise<{ referrerRewardIds: string[] }> {
  if (plan.status === "lapsed") {
    await closeReferral(
      scope,
      plan.referralId,
      { status: "lapsed", requestId: input.requestId },
      tx,
    );
    return { referrerRewardIds: [] };
  }
  await closeReferral(
    scope,
    plan.referralId,
    {
      status: "rewarded",
      refereeGold: plan.refereeGold,
      referrerGold: plan.referrerGold,
      referrerOutcome: plan.referrerOutcome,
      requestId: input.requestId,
      receiptId: input.receiptId,
    },
    tx,
  );
  await insertLedgerRows(
    scope,
    [
      {
        membershipId: input.refereeMembershipId,
        type: "bonus_referral",
        points: plan.refereeGold,
        programVersion: null,
        requestId: input.requestId,
        receiptId: input.receiptId,
        idempotencyKey: `${plan.referralId}:referee`,
        ref: { requestId: input.requestId, receiptId: input.receiptId },
      },
    ],
    tx,
  );
  const referrer = plan.referrer;
  if (!referrer || plan.referrerGold <= 0) return { referrerRewardIds: [] };

  await insertLedgerRows(
    scope,
    [
      {
        membershipId: referrer.id,
        type: "bonus_referral",
        points: plan.referrerGold,
        programVersion: null,
        requestId: null,
        receiptId: null,
        idempotencyKey: `${plan.referralId}:referrer`,
        ref: {},
      },
    ],
    tx,
  );
  const before = stateOf(referrer);
  const outcome = applyAward(
    before,
    bonusAward(points(plan.referrerGold), before.streak),
    input.versions,
    input.now,
  );
  await updateMembershipLoyalty(
    scope,
    referrer.id,
    {
      progressGold: outcome.state.progress,
      ingotsCompleted: outcome.state.ingotsCompleted,
      ingotStartedAt: outcome.state.ingotStartedAt,
      milestonesReached: outcome.state.milestonesReached,
      goldShortfall: outcome.state.shortfall,
      tier: outcome.state.tier,
      streakWeeks: outcome.state.streak.weeks,
      streakLastWeekStart: outcome.state.streak.lastWeekStart,
    },
    tx,
  );
  const unlocked: NewReward[] = [
    ...outcome.milestones.map((m) => ({
      membershipId: referrer.id,
      kind: "milestone" as const,
      label: m.reward,
      ingotNumber: m.ingotNumber,
      milestonePercent: m.percent,
      rewardsVersion: m.rewardsVersion,
      isMystery: m.isMystery,
      requestId: null,
    })),
    ...outcome.ingots.map((i) => ({
      membershipId: referrer.id,
      kind: "main" as const,
      label: i.mainReward.text,
      ingotNumber: i.ingotNumber,
      milestonePercent: null,
      rewardsVersion: i.rewardsVersion,
      isMystery: false,
      requestId: null,
    })),
  ];
  const referrerRewardIds = await insertRewards(scope, unlocked, tx);
  // P3-11 step C: the referrer hears that their friend's first visit paid them (in-app, push as any transactional
  // notice: mute and quiet hours apply). A capped or left referrer gets no notice: there is nothing to tell.
  await notify(scope, tx, [referrer.userId], {
    type: "referral_bonus",
    shopId: scope.shopId,
    payload: { shopId: scope.shopId, referralId: plan.referralId, gold: plan.referrerGold },
  });
  const target = [{ kind: "user" as const, id: referrer.userId }];
  await publishRealtime(scope, tx, target, {
    type: "points_credited",
    data: { shopId: scope.shopId },
  });
  for (const rewardId of referrerRewardIds)
    await publishRealtime(scope, tx, target, {
      type: "reward_unlocked",
      data: { shopId: scope.shopId, rewardId },
    });
  return { referrerRewardIds };
}

/**
 * After the reversal of an award: when it was a referral's qualifying award, the bonuses stay and the referral goes to
 * the fraud monitor for review (`referral_award_reversed`, DECISIONS 4 Dec), through the worker after commit.
 */
export async function flagReversedReferral(
  scope: ShopScope,
  receiptId: string,
  tx: Transaction,
): Promise<boolean> {
  const referralId = await referralQualifiedBy(scope, receiptId, tx);
  if (!referralId) return false;
  await writeOutbox(scope, tx, "fraud", "referral-flag", {
    entity: "referral",
    referralId,
    rule: "referral_award_reversed",
  });
  return true;
}
