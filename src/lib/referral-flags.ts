/**
 * Referral fraud-monitor rule names (fraud_flags.rule; P3-11, the P4-08 monitor lists flags by rule). Node-free so
 * client code can read them: `@/lib/referrals` imports `@/lib/codes` (`node:crypto`), which would put the browser
 * crypto polyfill in the client bundle (KI-328). `@/lib/referrals` re-exports these.
 */
export const REFERRAL_FLAG_RULES = {
  unknown: "referral_unknown_code",
  other_shop: "referral_other_shop",
  self: "referral_self",
  sameDevice: "referral_same_device",
  reversed: "referral_award_reversed",
} as const;
export type ReferralFlagRule = (typeof REFERRAL_FLAG_RULES)[keyof typeof REFERRAL_FLAG_RULES];
