import "server-only";

/**
 * Takes personal data out of a customer's note before it goes to the AI provider (P3-02). Best effort: a staff name
 * that opens a sentence gets through. `redactText` (logs) isn't used here: it would also remove amounts and dates.
 */
export const EMAIL_OR_HANDLE = /\S+@\S+|@[\p{L}\p{N}_]+/gu;
/** Seven digits or more, however they are spaced. */
export const PHONE = /\+?\(?\p{Nd}(?:[\s().\-–/]{0,3}\p{Nd}){6,}/gu;
const POSTCODE = /\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/gi;
/** Member IDs and codes (`CODE_ALPHABET`), with or without the dash. */
const CODE = /\b[2-9A-HJKMNP-TV-Z]{3}[- ]?[2-9A-HJKMNP-TV-Z]{3}\b/gi;
const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;
const SENTENCE_START = /(?:^|[.!?…\n])[\s"'“‘(]*$/u;
const AFTER_TITLE = /\b(?:mr|mrs|ms|miss|dr)\.\s*$/i;
/** Capitalised in mid-sentence without being a name: "I'm", "Monday". */
const NOT_A_NAME = /^(?:I['’].*|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?)$/;
const PLACEHOLDER = /\[(?:name|private)\]/g;

/** One spelling per character, without the invisible ones: full-width digits become digits. */
export const plainText = (text: string): string =>
  text.normalize("NFKC").replace(/(?![\t\n\r])[\p{Cc}\p{Cf}\p{Me}\p{Variation_Selector}]/gu, "");

/** "Priya's" → "priya", "O'Brien" → "obrien", "José" → "jose". */
const fold = (word: string): string =>
  word
    .normalize("NFD")
    .replace(/['’]s$/i, "")
    .replace(/[\p{M}'’]/gu, "")
    .toLowerCase();

/** The note as the provider may see it; empty when nothing but placeholders is left. */
export function redactNote(note: string, ownName: string): string {
  const own = new Set(
    (plainText(ownName).match(WORD) ?? [])
      .flatMap((w) => fold(w).split("-"))
      .filter((part) => part.length > 1),
  );
  const isName = (word: string, before: string): boolean =>
    fold(word)
      .split("-")
      .some((part) => own.has(part)) ||
    (/^\p{Lu}.*\p{Ll}/u.test(word) &&
      !NOT_A_NAME.test(word) &&
      (!SENTENCE_START.test(before) || AFTER_TITLE.test(before)));

  const text = plainText(note)
    .trim()
    .replace(EMAIL_OR_HANDLE, "[private]")
    .replace(POSTCODE, "[private]")
    .replace(PHONE, "[private]")
    // Six plain letters are a code only in capitals, or "better" would go.
    .replace(CODE, (m) => (/\d/.test(m) || /^[A-Z]{6}$/.test(m) ? "[private]" : m))
    .replace(WORD, (word, at: number, all: string) =>
      isName(word, all.slice(0, at)) ? "[name]" : word,
    );
  return /[\p{L}\p{N}]/u.test(text.replace(PLACEHOLDER, "")) ? text : "";
}
