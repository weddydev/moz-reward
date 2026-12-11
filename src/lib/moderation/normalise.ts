/**
 * Text normalisation for the prohibited-keyword matcher (P4-04 plan §3). Pure and client-safe: the same function
 * normalises listing text, the configured terms and the allowed exceptions, so the three always compare alike.
 *
 * Steps: NFKD and strip combining marks (`vápe` → `vape`, full-width digits → ASCII); drop invisible format characters
 * (`\p{Cf}`: zero-width space and joiners, soft hyphen, BOM); lower-case; fold the common Cyrillic/Greek look-alikes
 * to Latin; split into tokens on anything but letters, digits and the leetspeak symbols; join runs of 3+ single
 * characters (`v a p e`, `V.A.P.E`, `v-a-p-e`); map leetspeak inside tokens that contain a letter (`v4pe` → `vape`),
 * leaving all-digit tokens alone so prices and sizes stay numbers.
 */

const FORMAT_CHARS = /\p{Cf}/gu;
const COMBINING_MARKS = /\p{M}/gu;

/** Cyrillic and Greek lower-case letters that render like Latin ones (after `toLowerCase`). */
const CONFUSABLES: Readonly<Record<string, string>> = {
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
 * NFKD, combining marks and format characters removed, lower-cased, look-alikes folded. Used as is by the contact
 * detector (which needs `@`, `.` and digits intact) and as the first step of `tokens`.
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(FORMAT_CHARS, "")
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
