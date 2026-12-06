import "server-only";
import { REFERRAL_FLAG_RULES } from "@/lib/referrals";
import { sharedDeviceSessions } from "@/server/auth/device-signal";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { type NewFraudFlag, recordFraudFlag } from "@/server/repos/fraud";
import {
  isOwnMembership,
  readOwnRefereeReferral,
  readReferralParties,
  readRewardedReferral,
  screenReferral,
} from "@/server/repos/referrals";
import { audit } from "@/server/services/audit";

/** moz_worker: the screen's verdict and the flag, after the producer's own scope has seen the row. */
const SCREEN_SCOPE = systemScope("worker: screen a referral for a shared device");
const FLAG_SCOPE = systemScope("worker: record a referral fraud flag");
/** moz_worker: the two accounts behind a referral, and the shared-device count (a number only, migration 0043). */
const PARTIES_SCOPE = systemScope("worker: the accounts behind a referral, for the device screen");
const DEVICE_SCOPE = systemScope("worker: did a referrer and their friend share a device lately");

export type ReferralJobResult =
  | { referralId: string; verdict: "eligible" | "rejected" | "already-screened" }
  | { flagged: boolean; rule: string }
  | { skipped: "not-visible" };

/** One flag (and one audit row) per rule and entity, however often the job runs. */
async function raise(flag: NewFraudFlag, shopId: string): Promise<boolean> {
  return transaction(FLAG_SCOPE, async (tx) => {
    const isNew = await recordFraudFlag(FLAG_SCOPE, flag, tx);
    if (isNew) {
      await audit(tx, {
        actor: FLAG_SCOPE,
        action: "fraud_flag.raise_referral",
        entity: flag.entity,
        entityId: flag.entityId,
        meta: { rule: flag.rule, shopId },
      });
    }
    return isNew;
  });
}

/**
 * `fraud:referral-screen` (P3-11, PRODUCT §10 "self-referral blocked (same user/device)"): the join that attributed
 * a friend asks the worker whether the referrer and the friend were seen on the same device (P1-12's signal: a
 * session pair with the same IP address and user agent in the last 30 days; only a count comes back). Shared →
 * `rejected` and a `referral_same_device` flag; otherwise `eligible`, so the friend's first approved purchase can pay
 * both. Runs under the friend's scope first (only their own referral), then moz_worker. Idempotent.
 */
export async function screenReferralJob(
  payload: { referralId: string },
  scope: TenantScope,
): Promise<ReferralJobResult> {
  const { referralId } = payload;
  const own = scope.kind === "customer" ? await readOwnRefereeReferral(scope, referralId) : null;
  if (!own) {
    log().info({ referralId, scope: scope.kind }, "referral screen skipped: not visible");
    return { skipped: "not-visible" };
  }
  if (own.status !== "pending") return { referralId, verdict: "already-screened" };
  const parties = await readReferralParties(PARTIES_SCOPE, referralId);
  if (!parties || parties.status !== "pending") return { referralId, verdict: "already-screened" };
  const matches = await sharedDeviceSessions(
    DEVICE_SCOPE,
    parties.referrerUserId,
    parties.refereeUserId,
  );
  const sharedDevice = matches > 0;
  const moved = await transaction(SCREEN_SCOPE, (tx) =>
    screenReferral(SCREEN_SCOPE, referralId, { sharedDevice }, tx),
  );
  if (!moved) return { referralId, verdict: "already-screened" };
  if (sharedDevice) {
    const created = await raise(
      {
        rule: REFERRAL_FLAG_RULES.sameDevice,
        entity: "referral",
        entityId: referralId,
        details: { shopId: parties.shopId, referralId, signal: "ip+ua", matches },
      },
      parties.shopId,
    );
    log().warn(
      { referralId, shopId: parties.shopId, rule: REFERRAL_FLAG_RULES.sameDevice, created },
      "fraud flag: referral between accounts seen on the same device",
    );
  }
  return { referralId, verdict: sharedDevice ? "rejected" : "eligible" };
}

type FlagPayload =
  | {
      entity: "membership";
      membershipId: string;
      rule: "referral_unknown_code" | "referral_other_shop" | "referral_self";
    }
  | { entity: "referral"; referralId: string; rule: "referral_award_reversed" };

/**
 * `fraud:referral-flag` (P3-11): a join that used an unknown code, another shop's code or the member's own code (the
 * join itself went on without attribution), or the reversal of a referral's qualifying award (the bonuses stay;
 * DECISIONS 4 Dec). Checked under the producer's scope first: the joiner's own membership, or a referral of the
 * reversing team member's shop. The flag holds ids only, never the code that was typed.
 */
export async function flagReferralJob(
  payload: FlagPayload,
  scope: TenantScope,
): Promise<ReferralJobResult> {
  if (payload.entity === "membership") {
    const own =
      scope.kind === "customer" ? await isOwnMembership(scope, payload.membershipId) : null;
    if (!own) return { skipped: "not-visible" };
    const flagged = await raise(
      {
        rule: payload.rule,
        entity: "membership",
        entityId: payload.membershipId,
        details: { shopId: own.shopId, membershipId: payload.membershipId },
      },
      own.shopId,
    );
    return { flagged, rule: payload.rule };
  }
  const referral =
    scope.kind === "shop" ? await readRewardedReferral(scope, payload.referralId) : null;
  if (!referral) return { skipped: "not-visible" };
  const flagged = await raise(
    {
      rule: payload.rule,
      entity: "referral",
      entityId: payload.referralId,
      details: {
        shopId: referral.shopId,
        referralId: payload.referralId,
        receiptId: referral.receiptId,
      },
    },
    referral.shopId,
  );
  return { flagged, rule: payload.rule };
}
