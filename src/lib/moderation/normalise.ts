/**
 * Text normalisation for the prohibited-keyword matcher (P4-04 plan §3). Pure and client-safe: the same function
 * normalises listing text, the configured terms and the allowed exceptions, so the three always compare alike.
 *
 * Steps: NFKD and strip combining marks (`vápe` → `vape`, full-width digits → ASCII); drop invisible characters
 * (`\p{Cf}` and every Default_Ignorable code point: zero-width space and joiners, soft hyphen, BOM, variation
 * selectors, Hangul fillers; plus the Braille blank U+2800); fold every script's decimal digits to ASCII; lower-case;
 * fold the common Cyrillic/Greek/Armenian look-alikes, dotless i, script g and small capitals to Latin; split into tokens on anything but letters, digits and the leetspeak symbols; join runs of 3+ single
 * characters (`v a p e`, `V.A.P.E`, `v-a-p-e`); map leetspeak inside tokens that contain a letter (`v4pe` → `vape`),
 * leaving all-digit tokens alone so prices and sizes stay numbers.
 */

/** Characters that draw as nothing (or a blank) and would split a word: P4-A close security review S1. */
const INVISIBLE_CHARS = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const DECIMAL_DIGIT = /\p{Nd}/u;
const NON_ASCII_DIGITS = /(?![0-9])\p{Nd}/gu;

/**
 * A decimal digit's value in any script. Unicode encodes decimal digits only in contiguous runs of ten, 0 to 9
 * (a stability guarantee), so the value is the distance from the start of the run, mod 10.
 */
function digitValue(c: string): string {
  const cp = c.codePointAt(0) ?? 0;
  let back = 0;
  while (back < 60 && DECIMAL_DIGIT.test(String.fromCodePoint(cp - back - 1))) back += 1;
  return String(back % 10);
}
const COMBINING_MARKS = /\p{M}/gu;

/**
 * Letters that render like Latin ones (after `toLowerCase`): Cyrillic, Greek and Armenian look-alikes, dotless i,
 * script g and the small capitals (P4-A close security review S1).
 */
const CONFUSABLES: Readonly<Record<string, string>> = {
  ı: "i",
  ɡ: "g",
  ɑ: "a",
  һ: "h",
  ԁ: "d",
  ԛ: "q",
  ԝ: "w",
  օ: "o",
  ս: "u",
  ᴀ: "a",
  ʙ: "b",
  ᴄ: "c",
  ᴅ: "d",
  ᴇ: "e",
  ꜰ: "f",
  ɢ: "g",
  ʜ: "h",
  ɪ: "i",
  ᴊ: "j",
  ᴋ: "k",
  ʟ: "l",
  ᴍ: "m",
  ɴ: "n",
  ᴏ: "o",
  ᴘ: "p",
  ʀ: "r",
  ꜱ: "s",
  ᴛ: "t",
  ᴜ: "u",
  ᴠ: "v",
  ᴡ: "w",
  ʏ: "y",
  ᴢ: "z",
  а: "a",
  в: "b",
  е: "e",
  ё: "e",
  і: "i",
  ј: "j",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  ѕ: "s",
  т: "t",
  у: "y",
  х: "x",
  α: "a",
  β: "b",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "gu");

const LEET: Readonly<Record<string, string>> = {
  "4": "a",
  "3": "e",
  "1": "i",
  "0": "o",
  "5": "s",
  "7": "t",
  $: "s",
  "@": "a",
  "!": "i",
};
const LEET_SYMBOLS = /[$@!]/g;
const LEET_ANY = /[431057$@!]/g;
const TOKEN_SPLIT = /[^a-z0-9$@!]+/;
const HAS_LETTER = /[a-z]/;
/** A run this long of single characters is a spaced-out word (`g u n`); two (`e g`, `8 x`) is left alone. */
const MIN_SPACED_RUN = 3;

/**
 * NFKD, combining marks and invisible characters removed, digits folded to ASCII, lower-cased, look-alikes folded. Used as is by the contact
 * detector (which needs `@`, `.` and digits intact) and as the first step of `tokens`.
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(INVISIBLE_CHARS, "")
    .replace(NON_ASCII_DIGITS, digitValue)
    .toLowerCase()
    .replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c);
}

function joinSpacedRuns(raw: readonly string[]): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= MIN_SPACED_RUN) out.push(run.join(""));
    else out.push(...run);
    run = [];
  };
  for (const t of raw) {
    if (t.length === 1) run.push(t);
    else {
      flush();
      out.push(t);
    }
  }
  flush();
  return out;
}

function deLeet(token: string): string {
  // Edge symbols are punctuation, not letters: "knife!" stays "knife", "$100" stays "100".
  const trimmed = token.replace(/^[$@!]+|[$@!]+$/g, "");
  if (trimmed === "") return "";
  if (!HAS_LETTER.test(trimmed)) return trimmed.replace(LEET_SYMBOLS, "");
  return trimmed.replace(LEET_ANY, (c) => LEET[c] ?? c);
}

/** The matcher's tokens for a text: what terms and exceptions are compared against. */
export function tokens(text: string): string[] {
  const raw = cleanText(text)
    .split(TOKEN_SPLIT)
    .filter((t) => t !== "");
  return joinSpacedRuns(raw)
    .map(deLeet)
    .filter((t) => t !== "");
}

/** A term or phrase in its canonical form (tokens joined by one space); "" when nothing is left. */
export function normalise(text: string): string {
  return tokens(text).join(" ");
}
