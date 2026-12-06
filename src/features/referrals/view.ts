import { isReferralBonus, REFERRAL_BONUS_INVALID } from "@/lib/referral-invite";

/** Refer a friend copy and the owner's bonus field (P3-11; PRODUCT §4, §10). Pure and client-safe. */

const gold = (n: number): string => `${n.toLocaleString("en-GB")} gold`;

/** The invite card's bonus line: both sides get the shop's bonus at the friend's first approved visit. */
export const inviteBonusLine = (bonusGold: number): string =>
  `You and your friend each get ${gold(bonusGold)} when their first visit is approved.`;

/** What the share sheet (or the copied text) says beside the link. */
export const inviteShareText = (shopName: string, bonusGold: number): string =>
  `Join me at ${shopName} on Moz Rewards: we each get ${gold(bonusGold)} after your first visit.`;

/**
 * The owner's form: referrals off → null (what is typed is kept on screen, not sent); on → a whole number of gold from
 * 1 to 1,000 typed as plain digits (no decimals, exponents or signs), else the server's own message.
 */
export function parseBonusField(
  on: boolean,
  text: string,
): { ok: true; bonusGold: number | null } | { ok: false; message: string } {
  if (!on) return { ok: true, bonusGold: null };
  const t = text.trim();
  const n = /^\d{1,4}$/.test(t) ? Number(t) : Number.NaN;
  return isReferralBonus(n)
    ? { ok: true, bonusGold: n }
    : { ok: false, message: REFERRAL_BONUS_INVALID };
}
