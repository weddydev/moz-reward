/**
 * Refer a friend rules (P3-11; PRODUCT §4, §10; SECURITY §6; plan docs/plans/P3-11.md; DECISIONS 6 Dec "P3-11").
 * Pure: the cap counts London calendar months from an injected `now`, so a month with a clock change (23 or 25 hours
 * on one day) counts like any other.
 *
 * - A member's invite code is random (`REFERRAL_CODE_LENGTH` characters of the shop-code alphabet, ~49 bits), never
 *   the member ID, and one per membership.
 * - A friend is attributed only when they join the shop for the first time; the device screen (worker) decides whether
 *   the referral can pay; the friend's first approved purchase after that pays both, by the shop's setting at the time.
 * - At most `REFERRER_MONTHLY_CAP` paid bonuses per referrer per shop per UK calendar month; the friend's own bonus
 *   is not capped.
 */
import { CODE_ALPHABET, generateCode, normaliseCode } from "./codes";
import { londonMonthStart } from "./time";

export const REFERRAL_CODE_LENGTH = 10;
/** PRODUCT §10: "Cap 10 referral bonuses per referrer per month". */
export const REFERRER_MONTHLY_CAP = 10;
/** The shop's bonus (gold each), when referrals are on. */
export const REFERRAL_BONUS_MIN = 1;
export const REFERRAL_BONUS_MAX = 1000;

export const REFERRAL_STATUSES = ["pending", "eligible", "rewarded", "lapsed", "rejected"] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];
/**
 * What the referrer got at a rewarded referral: `paid`; `cap` (10 already this month); `left` (left the shop, or the
 * account is blocked or erased); `approver` (they approved the friend's award themselves: the self-award ban, PRODUCT §5).
 */
export const REFERRER_OUTCOMES = ["paid", "cap", "left", "approver"] as const;
export type ReferrerOutcome = (typeof REFERRER_OUTCOMES)[number];

/** `referral_attribute`'s answer (migration 0108); only `attributed` creates a referral. */
export const ATTRIBUTION_OUTCOMES = [
  "attributed",
  "unknown",
  "other_shop",
  "self",
  "referrer_left",
  "not_new",
] as const;
export type AttributionOutcome = (typeof ATTRIBUTION_OUTCOMES)[number];

/** Fraud-monitor rule names (fraud_flags.rule; the P4-08 monitor lists flags by rule). */
export const REFERRAL_FLAG_RULES = {
  unknown: "referral_unknown_code",
  other_shop: "referral_other_shop",
  self: "referral_self",
  sameDevice: "referral_same_device",
  reversed: "referral_award_reversed",
} as const;
export type ReferralFlagRule = (typeof REFERRAL_FLAG_RULES)[keyof typeof REFERRAL_FLAG_RULES];

/** The rules a join can raise. */
export type JoinFlagRule =
  | typeof REFERRAL_FLAG_RULES.unknown
  | typeof REFERRAL_FLAG_RULES.other_shop
  | typeof REFERRAL_FLAG_RULES.self;

/** The join outcomes that raise a fraud flag (the join itself goes on without attribution). */
export function attributionFlag(outcome: AttributionOutcome): JoinFlagRule | null {
  switch (outcome) {
    case "unknown":
      return REFERRAL_FLAG_RULES.unknown;
    case "other_shop":
      return REFERRAL_FLAG_RULES.other_shop;
    case "self":
      return REFERRAL_FLAG_RULES.self;
    case "attributed":
    case "referrer_left":
    case "not_new":
      return null;
  }
}

export const generateReferralCode = (): string => generateCode(REFERRAL_CODE_LENGTH);

/** A code from a link or typed in, as stored, or null when it can't be one (wrong length or alphabet). */
export const normaliseReferralCode = (input: string): string | null =>
  normaliseCode(input, REFERRAL_CODE_LENGTH);

/** The SQL CHECK's character class, from the same alphabet (migration 0108 spells it out; a test compares). */
export const REFERRAL_CODE_PATTERN = `^[${CODE_ALPHABET}]{${String(REFERRAL_CODE_LENGTH)}}$`;

export const isReferralBonus = (n: number): boolean =>
  Number.isInteger(n) && n >= REFERRAL_BONUS_MIN && n <= REFERRAL_BONUS_MAX;

/** The UK calendar month `now` falls in: [start, next month's start). */
export function referralCapWindow(now: Date): { from: Date; to: Date } {
  const from = londonMonthStart(now);
  // Any instant 32 days after the 1st (00:00 UK) is in the next month; its own month start is the end.
  const to = londonMonthStart(new Date(from.getTime() + 32 * 24 * 60 * 60 * 1000));
  return { from, to };
}

/**
 * What the referrer gets at the friend's qualifying approval: nothing when they have left the shop (or their account
 * is closed), nothing when they approved the award themselves (no team member awards their own account), nothing
 * when they already had `REFERRER_MONTHLY_CAP` paid bonuses this month, else the bonus.
 */
export function referrerOutcome(input: {
  referrerActive: boolean;
  referrerIsApprover: boolean;
  paidThisMonth: number;
}): ReferrerOutcome {
  if (!input.referrerActive) return "left";
  if (input.referrerIsApprover) return "approver";
  return input.paidThisMonth >= REFERRER_MONTHLY_CAP ? "cap" : "paid";
}

/** Gold for both sides at a qualifying approval, by the setting in force then (null = referrals off → lapsed). */
export function referralBonus(
  bonusGold: number | null,
  outcome: ReferrerOutcome,
): { status: "rewarded"; refereeGold: number; referrerGold: number } | { status: "lapsed" } {
  if (bonusGold === null || !isReferralBonus(bonusGold)) return { status: "lapsed" };
  return {
    status: "rewarded",
    refereeGold: bonusGold,
    referrerGold: outcome === "paid" ? bonusGold : 0,
  };
}

/** The invite link a member shares: the shop's landing page carrying their code. */
export function referralLink(origin: string, shopCode: string, code: string): string {
  const url = new URL(`/s/${encodeURIComponent(shopCode)}`, origin);
  url.searchParams.set("ref", code);
  return url.toString();
}
