/**
 * Refer a friend, the parts the browser needs too (P3-11; plan docs/plans/P3-11.md): the invite link, the `?ref=`
 * value carried from the shop's landing page through sign-in to the join, and the bonus bounds the owner's form
 * checks as you type. Client-safe (no Node imports); the server rules are in `./referrals`.
 */

/** The shop's bonus (gold each), when referrals are on. */
export const REFERRAL_BONUS_MIN = 1;
export const REFERRAL_BONUS_MAX = 1000;

export const isReferralBonus = (n: number): boolean =>
  Number.isInteger(n) && n >= REFERRAL_BONUS_MIN && n <= REFERRAL_BONUS_MAX;

export const REFERRAL_BONUS_INVALID = `Enter a whole number of gold from ${String(REFERRAL_BONUS_MIN)} to ${String(REFERRAL_BONUS_MAX)}, or turn referrals off.`;

/** Longest `?ref=` value carried through sign-in and join (a real code is 10 characters; longer is dropped). */
export const INVITE_REF_MAX = 32;
const PRINTABLE = /^[\x20-\x7E]+$/;

/**
 * The `?ref=` value of the landing page as the join will send it, or null. Kept as typed (trimmed) when it is short
 * printable text, so a tampered code still reaches the join and is flagged there (DECISIONS 6 Dec "P3-11 step A");
 * a repeated parameter, an empty, over-long or non-printable value is dropped (no attribution, no flag).
 */
export function inviteRef(value: string | string[] | undefined): string | null {
  if (typeof value !== "string") return null;
  const ref = value.trim();
  return ref.length > 0 && ref.length <= INVITE_REF_MAX && PRINTABLE.test(ref) ? ref : null;
}

/** The landing page that opens the join sheet (back from sign-in, or a tap before hydration), keeping the code. */
export function landingJoinPath(shopCode: string, ref: string | null): string {
  const query = new URLSearchParams({ join: "1" });
  if (ref) query.set("ref", ref);
  return `/s/${encodeURIComponent(shopCode)}?${query.toString()}`;
}

/** The invite link a member shares: the shop's landing page carrying their code. */
export function referralLink(origin: string, shopCode: string, code: string): string {
  const url = new URL(`/s/${encodeURIComponent(shopCode)}`, origin);
  url.searchParams.set("ref", code);
  return url.toString();
}
