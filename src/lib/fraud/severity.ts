import { FRAUD_LIMITS, farOverShopAverage } from "./rules";
import type { FraudFlagEvidence } from "./details";

/** `fraud_flags.severity` (P4-08 plan §2); the admin list sorts and filters by it, and high is named in the alert. */
export const FRAUD_SEVERITIES = ["low", "medium", "high"] as const;
export type FraudSeverity = (typeof FRAUD_SEVERITIES)[number];

/** Game refusals that mean a forged or replayed session, not a fast hand. */
const FORGED_GAME_REASONS: ReadonlySet<string> = new Set([
  "unknown_session",
  "seed_mismatch",
  "replay",
]);
const FAST_GAME_REASONS: ReadonlySet<string> = new Set(["too_fast", "burst"]);

/**
 * A flag's severity from its rule and evidence (the same function grades a new flag and backfills an old one).
 * Severity orders the review queue only: no flag acts on its own (DPIA F1/F3).
 */
export function flagSeverity(flag: FraudFlagEvidence): FraudSeverity {
  switch (flag.rule) {
    case "award_over_shop_average":
      return farOverShopAverage(flag.details) ? "high" : "medium";
    case "staff_customer_weekly":
      return flag.details.awards > FRAUD_LIMITS.staffCustomerWeeklyHigh ? "high" : "medium";
    case "award_same_device":
      // Every shared key seen only in-shop (shop Wi-Fi, S2) → medium; P1-12's session matches stay high.
      return flag.details.outsideShop === 0 ? "medium" : "high";
    case "device_many_accounts":
      return flag.details.accounts >= FRAUD_LIMITS.deviceAccountsMedium ? "medium" : "low";
    case "game_score_implausible": {
      const { reason, score } = flag.details;
      if (FORGED_GAME_REASONS.has(reason)) return "high";
      // A fast-tapping child's small score (P4-B close review C6).
      if (FAST_GAME_REASONS.has(reason) && score < FRAUD_LIMITS.gameImplausibleLowScore)
        return "low";
      return "medium";
    }
    case "request_far_from_shop":
      return flag.details.distanceKm > FRAUD_LIMITS.farFromShopMediumKm ? "medium" : "low";
    case "award_to_team_member":
    case "referral_self":
      return "high";
    case "device_signal_cap":
      return "low";
    case "customer_daily_awards":
    case "game_score_pattern":
    case "referral_unknown_code":
    case "referral_other_shop":
    case "referral_same_device":
    case "referral_award_reversed":
    case "referral_velocity":
      return "medium";
  }
}
