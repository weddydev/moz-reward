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
/**
 * The rest of Unicode's look-alikes (UTS #39 confusables.txt, 6 Aug 2026) for one Latin letter, by that letter: Latin,
 * Greek, Cyrillic, Armenian, Cherokee, Coptic and Lisu. Arabic, Hebrew and Indian scripts are left out on purpose:
 * people here write in them.
 */
const MORE_LOOK_ALIKES: Readonly<Record<string, string>> = {
  a: "\uAB64\uA4EE",
  b: "\u{1D207}\uA4D0",
  c: "\u03C2\u2CA5\u1C83\uABAF\uA4DA",
  d: "\u{1018B}\uA4D2\uA4D3",
  e: "\uAB32\u04BD\uA4F0",
  f: "\u{1017E}\uAB35\uA799\u0192\u0284\u1E9D\u0584\u{1D213}\uA4DD",
  g: "\u1D83\u018D\u0581\uA4D6",
  h: "\u0570\uA4E7",
  i: "\u0269\u2C93\uA647\u0582\uAB75\uA7FE\uA4F2",
  j: "\u0237\u03F3\u0575\uA4D9",
  k: "\uA4D7",
  l: "\uA781\u01C0\u04CF\u{1D22A}\uA4E1",
  m: "\uA4DF",
  n: "\u0578\u057C\uA4E0",
  o: "\u1D11\uAB3D\u03C3\u2C9F\u03ED\u1C82\uA4F3",
  p: "\u00FE\u01BF\u03F8\u2CA3\u2CCF\uA4D1",
  q: "\u0563\u0566",
  r: "\uAB47\uAB48\u1D26\u2C85\u0433\uAB81\u{1D216}\uA4E3",
  s: "\u01BD\uABAA\uA4E2",
  t: "\uA4D4",
  u: "\uA79F\uAB4E\uAB52\u028B\uA4F4",
  v: "\u0475\uABA9\u{1D20D}\uA4E6",
  w: "\u026F\uA7FA\u2CBD\u0461\u0448\u0561\uAB83\uABA4\u{1D20C}\uA4EA",
  x: "\uA4EB",
  y: "\u0263\u1D8C\u1EFF\uAB5A\u03B3\u2CA9\u04AF\uA4EC",
  z: "\u2C6C\u2C8D\uAB93\uA4DC",
};
/** Capitals that look like another letter than their small form does (Greek Nu is N, nu is v): folded before lower-casing. */
const CAPITAL_LOOK_ALIKES: Readonly<Record<string, string>> = {
  a: "\u13AA",
  b: "\u0184\u042C\u13CF\uA7B4\u2C82\u13F4",
  d: "\u13E7\u13A0",
  e: "\u13AC",
  f: "\u03DC",
  g: "\u050C\u13C0\u13F3",
  h: "\u13C2\u0397\u2C8E\u13BB",
  j: "\uA7B2\u13AB",
  k: "\u2C94\u13E6",
  l: "\u2CD0\u13DE",
  m: "\u039C\u03FA\u2C98\u13B7",
  n: "\u039D\u2C9A",
  p: "\u13E2",
  r: "\u024C\u13A1\u13D2",
  s: "\u054F\u13D5",
  t: "\u2CA6\u13A2",
  x: "\uA7B3\u2CAC",
  y: "\u03A5\u13A9\u13BD",
  z: "\u0396",
};
const byLookAlike = (table: Readonly<Record<string, string>>): [string, string][] =>
  Object.entries(table).flatMap(([letter, chars]) =>
    Array.from(chars, (c): [string, string] => [c, letter]),
  );
const FOLD_CAPITALS = new Map(byLookAlike(CAPITAL_LOOK_ALIKES));
/** Cherokee's small letters are its capitals drawn small, so each reads as the same Latin letter. */
const SMALL_CHEROKEE = [...FOLD_CAPITALS]
  .filter(([c]) => /\p{Script=Cherokee}/u.test(c))
  .map(([c, letter]): [string, string] => [c.toLowerCase(), letter]);
const FOLD = new Map([
  ...Object.entries(CONFUSABLES),
  ...SMALL_CHEROKEE,
  ...byLookAlike(MORE_LOOK_ALIKES),
]);
/** The capital lunate sigma is drawn as a C; NFKD would make it an ordinary sigma, which reads as an o. */
const LUNATE_SIGMA = /\u03F9/g;
/** Every letter outside ASCII is looked up; one that isn't in a table stays as it is. */
const FOREIGN_LETTER = /[^\p{ASCII}]/gu;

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
    .replace(LUNATE_SIGMA, "C")
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .replace(INVISIBLE_CHARS, "")
    .replace(NON_ASCII_DIGITS, digitValue)
    .replace(FOREIGN_LETTER, (c) => FOLD_CAPITALS.get(c) ?? c)
    .toLowerCase()
    .replace(FOREIGN_LETTER, (c) => FOLD.get(c) ?? c);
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
