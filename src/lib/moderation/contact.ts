/**
 * Contact details in listing text (C-212a, P4-04 plan D8): buyers reach a seller only through the reveal flow
 * (P4-03), so a phone number, link or email typed into a title or description holds the listing for review.
 * Runs on `cleanText` (accents, invisible characters and look-alikes already folded; `@`, `.` and digits intact) and
 * on the matcher's tokens (spaced-out `w w w` / `dot com` spellings). A hit is a hold for a moderator, not a
 * refusal, so the patterns lean towards catching: a rare false positive (a run of clothing sizes starting with 0)
 * costs one approval.
 */
import { COUNTRIES, COUNTRY_CODES, type CountryCode } from "@/lib/countries";
import { cleanText } from "./normalise";

export const CONTACT_TERMS = {
  phone: "contact:phone",
  url: "contact:url",
  email: "contact:email",
} as const;
export type ContactTerm = (typeof CONTACT_TERMS)[keyof typeof CONTACT_TERMS];

const SEP = "[\\s.()\\-]*";
/** Every shop country's dialling code (44, 966, 91, 92), separators allowed between its digits too. */
const DIAL_CODES = COUNTRY_CODES.map((c) =>
  Array.from(COUNTRIES[c].dialCode.slice(1)).join(SEP),
).join("|");
/** + or 00 and a dialling code, an optional (0), then 9–10 digits, separators allowed between every digit. */
const PHONE_INTL = new RegExp(
  `(?:\\+|\\b00)${SEP}(?:${DIAL_CODES})${SEP}(?:0${SEP})?(?:\\d${SEP}){8,9}\\d`,
);
/** Any other country's: + or 00 right before 10 or more digits. "14+16" is sizes, 00 after a dot or comma is pence. */
const PHONE_ANY_COUNTRY = new RegExp(`(?:(?<!\\d)\\+|(?<![\\d.,])00)\\(?[1-9](?:${SEP}\\d){9}`);
/** The digits after the dialling code of a full mobile: its first digit, and how many there are. */
const MOBILES: Record<CountryCode, { first: string; length: number }> = {
  GB: { first: "7", length: 10 },
  SA: { first: "5", length: 9 },
  IN: { first: "[6-9]", length: 10 },
  PK: { first: "3", length: 10 },
};
/**
 * A gap as people group a number: two digits or more before the first one, three or more after each. A new sentence
 * or an opening bracket ("£650000. 2019 build", "85000 (12345 km)") starts something else.
 */
const GAP = "(?:(?!\\.\\s|\\s*\\()[\\s.()\\-]{1,3}(?=\\d{3}))?";
const mobileOf = (c: CountryCode): string =>
  `(${MOBILES[c].first}\\d(?:${GAP}\\d){${String(MOBILES[c].length - 2)}})(?!\\d)`;
/**
 * A full mobile without + or 00, its country's code first: nothing marks it as a number but its shape, so lists of
 * sizes (short groups) and price ranges (`isPrices`) are told apart. An Indian or Saudi one without its code or 0 is
 * not looked for: the Market is UK only, and price and size lists have the same shape ("Rs 64995-69995"). Should the
 * Market open there, add `mobileOf` for that country's listings only.
 */
const PHONE_BARE = [
  ...COUNTRY_CODES.map(
    (c) => `${COUNTRIES[c].dialCode.slice(1)}[\\s.()\\-]{0,3}(?:0[\\s.()\\-]{0,3})?${mobileOf(c)}`,
  ),
  // The shapes above are this file's constants, never a user's text; their cost on 100k characters is tested.
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
].map((shape) => new RegExp(`(?<!\\d[.,]?)${shape}`, "g"));
/** "75000-80000", "500 750 1000": two or more groups, each a round number or ending in 99. */
const isPrices = (digits: string): boolean => {
  const groups = digits.match(/\d+/g) ?? [];
  return groups.length > 1 && groups.every((g) => /(?:0|99)$/.test(g));
};
const hasBareMobile = (text: string): boolean =>
  PHONE_BARE.some((re) => [...text.matchAll(re)].some((hit) => !isPrices(hit[1] ?? "")));
/** A national number: 0, a non-zero digit, 8–9 more digits (10 or 11 in all), none glued to other digits. */
const PHONE_NATIONAL = new RegExp(`(?<!\\d)0${SEP}[1-9](?:${SEP}\\d){8,9}(?!\\d)`);
/** "0-3 3-6 6-9 9-12": two or more ranges in a row (baby sizes, in months). */
const RANGES = /(?<![\d-])\d{1,2}-\d{1,2}(?:\s{1,3}\d{1,2}-\d{1,2})+(?![\d-])/g;
/** How a number is written that no size is: a zero before another digit ("01-61"), or a mobile's 07 ("0-7 7-70 70-90"). */
const NUMBER_LIKE = /(?<!\d)0\d|^0-7/;
/** The number a chain goes on from: a digit or + and a gap. Before "0-3" only + and a code, or digits from a 0. */
const NUMBER_BEFORE = /[+\d][\s.()-]{1,3}$/;
const NUMBER_BEFORE_ZERO = /(?:\+\d{0,3}|(?<![\d.,])0\d{0,4})[\s.()-]{1,3}$/;
/** From 0 the digits can be a national number ("0-1 1-34 34-96"): sizes and ages from 0 take no wider steps. */
const WIDEST_FROM_ZERO = 18;
const LARGEST_FROM_ZERO = 60;
/**
 * Baby and age sizes: each range goes up and starts where the one before it ended. A number can be written that way
 * too, so a chain that reads like one (`NUMBER_LIKE`), goes on from one (`before`, the text in front of it) or takes
 * steps no size does is left for the patterns above.
 */
const isSizeChain = (ranges: string, before: string): boolean => {
  const fromZero = ranges.startsWith("0-");
  if (NUMBER_LIKE.test(ranges) || (fromZero ? NUMBER_BEFORE_ZERO : NUMBER_BEFORE).test(before))
    return false;
  return ranges
    .split(/\s+/)
    .map((r) => r.split("-").map(Number))
    .every(
      ([from = 0, to = 0], i, all) =>
        from < to &&
        (i === 0 || all[i - 1]?.[1] === from) &&
        (!fromZero || (to - from <= WIDEST_FROM_ZERO && to <= LARGEST_FROM_ZERO)),
    );
};
/** Dashes that people and keyboards put for "-". */
const DASHES = /[\u2010-\u2015\u2212\uFF0D]/g;
/** "o" or "O" written for zero next to digits ("O77OO 9OO123"). */
const LETTER_O_AS_ZERO = /o(?=[\s.-]*\d)|(?<=\d[\s.-]*)o/g;

const TLD =
  "(?:com|co\\.uk|org\\.uk|uk|org|net|io|me|info|biz|shop|store|online|site|app|ly|link|gg|tv|xyz)";
const URL_SCHEME = /\bhttps?:\/\/\S/;
const URL_WWW = /\bwww\s*\.\s*[a-z0-9-]/;
const URL_BARE = new RegExp(
  `\\b[a-z0-9][a-z0-9-]{0,62}(?:\\.[a-z0-9-]{1,63}){0,3}\\.${TLD}(?![a-z0-9])`,
);
const URL_SPELLED = new RegExp(
  `\\b[a-z0-9-]{1,63}\\s*(?:[([{]\\s*dot\\s*[)\\]}]|\\sdot\\s)\\s*(?:com|co|uk|net|org|io)\\b`,
);

const EMAIL = /[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,}/;
/** "jo at mail dot com", "jo(at)mail.com", "jo [at] mail [dot] com". A plain "." after a spelled-out "at" isn't
 * enough ("collect at home. Great condition"), so the spelled form needs a spelled "dot" or a bracketed "at". */
const EMAIL_SPELLED = new RegExp(
  "\\b[a-z0-9._%+-]{1,64}\\s*(?:[([{]\\s*at\\s*[)\\]}]|\\sat\\s)\\s*[a-z0-9-]{1,63}\\s*(?:[([{]\\s*dot\\s*[)\\]}]|\\sdot\\s)\\s*[a-z]{2,}",
);
const EMAIL_BRACKET_AT = /\b[a-z0-9._%+-]{1,64}\s*[([{]\s*at\s*[)\]}]\s*[a-z0-9-]{1,63}\.[a-z]{2,}/;
const MAIL_PROVIDERS = new Set(["gmail", "googlemail", "hotmail", "icloud", "yahoo", "protonmail"]);
const DOT_TLDS = new Set(["com", "co", "uk", "net", "org", "io"]);

/** Contact-detail terms found in a text (cleaned here) and its matcher tokens, in `CONTACT_TERMS` order. */
export function findContactDetails(text: string, toks: readonly string[]): ContactTerm[] {
  const clean = cleanText(text);
  const found = new Set<ContactTerm>();

  const digitsSide = clean
    .replace(DASHES, "-")
    .replace(LETTER_O_AS_ZERO, "0")
    .replace(RANGES, (ranges: string, at: number, all: string) =>
      isSizeChain(ranges, all.slice(Math.max(0, at - 9), at)) ? "," : ranges,
    )
    // "4-5+12025550123": the + starts a number of its own, also when the chain before it stays.
    .replace(/(?<=\d-\d{1,2})(?=\+\d)/g, ",");
  if (
    PHONE_INTL.test(digitsSide) ||
    PHONE_ANY_COUNTRY.test(digitsSide) ||
    PHONE_NATIONAL.test(digitsSide) ||
    hasBareMobile(digitsSide)
  ) {
    found.add(CONTACT_TERMS.phone);
  }

  if (EMAIL.test(clean) || EMAIL_SPELLED.test(clean) || EMAIL_BRACKET_AT.test(clean)) {
    found.add(CONTACT_TERMS.email);
  }

  if (
    URL_SCHEME.test(clean) ||
    URL_WWW.test(clean) ||
    URL_SPELLED.test(clean) ||
    // an email's domain also looks like a bare domain: only count it when no email was seen
    (!found.has(CONTACT_TERMS.email) && URL_BARE.test(clean))
  ) {
    found.add(CONTACT_TERMS.url);
  }

  for (const [i, t] of toks.entries()) {
    if (MAIL_PROVIDERS.has(t)) found.add(CONTACT_TERMS.email);
    // "w w w . s h o p . c o m" is joined into one token by the normaliser
    if (t.length >= 6 && t.startsWith("www")) found.add(CONTACT_TERMS.url);
    if (t === "dot" && i > 0 && DOT_TLDS.has(toks[i + 1] ?? "")) found.add(CONTACT_TERMS.url);
  }

  return [CONTACT_TERMS.phone, CONTACT_TERMS.url, CONTACT_TERMS.email].filter((c) => found.has(c));
}
