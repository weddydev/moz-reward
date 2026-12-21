import "server-only";
import type { MemberId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { type MobileRule, parseMobile } from "@/server/services/phone";

/**
 * The Customers search box (P2-03, PRODUCT §14). One box searches by name, member ID or phone:
 * - a full mobile (without a country code: the shop's own country, DI-02) is looked up only through the blind index
 *   (HMAC of its E.164 form): exact number, never a prefix scan and never plaintext (phones are sealed);
 * - anything else long enough (`isSearchableName`) matches names and, when it reads as a member ID, that member ID
 *   exactly. A six-letter name like "Hassan" is also a valid member ID, so both are tried.
 * Names match accent-, case- and width-insensitively (P4-10, FOLLOWUPS L131): the definer (migration 0138) folds the
 * RAW term with public.moz_fold (NFKC, unaccent, lower), then escapes `% _ \` so they match themselves; folding an
 * escaped pattern would turn ＿ ％ ＼ back into wildcards (security design check 13 Dec [1]).
 */

export const SEARCH_MAX = 80;
/**
 * The longest box text the action takes (P4-10, FOLLOWUPS L131): a longer paste is still answered on its first
 * SEARCH_MAX characters rather than refused, which left the old results showing as if nothing had happened.
 */
export const SEARCH_INPUT_MAX = 2000;
/**
 * A name search needs this many folded characters (DECISIONS 29 Nov): the trigram index can't serve fewer, and the
 * definer refuses shorter terms.
 */
export const SEARCH_MIN = 3;
/** ...or this many when one of them is Chinese, Japanese or Korean, where many names are 2 characters (P4-10). */
export const SEARCH_MIN_SHORT_SCRIPTS = 2;
/**
 * Han (with 々 〆), kana and Hangul, as one regex character class written so that JavaScript and Postgres read it
 * alike. The definer (migration 0138) holds the same text, pinned by a unit test. Supplementary-plane ideographs
 * (Extension B on) are left out: rare in names, and Postgres needs another escape for them. 〇 is left out: unaccent
 * folds it to "0".
 */
export const SEARCH_SHORT_SCRIPTS =
  "[\\u1100-\\u11ff\\u3005-\\u3006\\u3040-\\u30ff\\u3130-\\u318f\\u31f0-\\u31ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\ua960-\\ua97f\\uac00-\\ud7ff\\uf900-\\ufaff]";
const SHORT_SCRIPTS = new RegExp(SEARCH_SHORT_SCRIPTS, "u");
/**
 * The term gives the trigram index something to look up (P4-10 A1 review M1): two letters or digits side by side, or
 * one after another character. pg_trgm splits '%term%' into words of letters and digits and pads a word only where
 * it doesn't touch the `%`, so '---', '…' or 'a--' give no trigram and the probe would read every profile on the
 * platform. The definer (migration 0138) refuses the same terms with the same rule ([[:alnum:]] there).
 */
const HAS_LOOKUP = /[\p{L}\p{N}]{2}|[^\p{L}\p{N}][\p{L}\p{N}]/u;

export type CustomerSearch =
  | { kind: "phone"; phoneHash: string }
  /** `term` is the box text as typed (trimmed, ≤ SEARCH_MAX characters); the definer folds and escapes it. */
  | { kind: "text"; term: string; memberId: MemberId | null }
  /** Too short and not a phone number: nothing is searched (the page asks for more). */
  | { kind: "short" };

/** Escapes LIKE's wildcards and its escape character (`ESCAPE '\'`). The admin searches use it. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * The app's count of the database's fold (moz_fold = lower(unaccent(NFKC))): NFKC, lower case, combining marks
 * dropped. Never longer than the database's: unaccent drops only combining marks (all of them dropped here too) and
 * may expand a letter (æ → ae), never shrink one; it leaves the CJK class alone. So a term the app sends is never
 * refused by the definer (integration test "the app's rule never sends a term the definer refuses").
 */
export function foldForLength(term: string): string {
  return term
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC");
}

/**
 * At least SEARCH_MIN folded characters, or SEARCH_MIN_SHORT_SCRIPTS with a Chinese, Japanese or Korean one; and
 * something for the trigram index to look up (HAS_LOOKUP).
 */
export function isSearchableName(term: string): boolean {
  const folded = foldForLength(term);
  const length = Array.from(folded).length;
  const long =
    length >= SEARCH_MIN || (length >= SEARCH_MIN_SHORT_SCRIPTS && SHORT_SCRIPTS.test(folded));
  return long && HAS_LOOKUP.test(folded);
}

export function parseCustomerSearch(
  input: string,
  blindIndex: (e164: string) => string,
  mobile: MobileRule,
): CustomerSearch | null {
  // Control characters are spaces (Postgres refuses NUL); cut by code point, never inside a surrogate pair.
  const q = Array.from(input.replace(/\p{Cc}/gu, " ").trim())
    .slice(0, SEARCH_MAX)
    .join("");
  if (!q) return null;
  const phone = parseMobile(q, mobile);
  if (phone.ok) return { kind: "phone", phoneHash: blindIndex(phone.e164) };
  if (!isSearchableName(q)) return { kind: "short" };
  return { kind: "text", term: q, memberId: normaliseMemberId(q) };
}
