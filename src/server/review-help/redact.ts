import "server-only";
import type { MemberId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { NOTE_MAX } from "@/lib/feedback";

/**
 * Takes personal data out of a customer's note before it goes to the AI provider (P3-02). Best effort: a staff name
 * that opens a sentence gets through. `redactText` (logs) isn't used here: it would also remove amounts and dates.
 */
export const EMAIL_OR_HANDLE = /\S+@\S+|@[\p{L}\p{N}_]+/gu;
/** Seven digits or more, however they are spaced. */
export const PHONE = /\+?\(?\p{Nd}(?:[\s().\-–/]{0,3}\p{Nd}){6,}/gu;
const POSTCODE = /\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/gi;
/** Codes (`CODE_ALPHABET`), with or without the dash; a digit in both halves, or "2nd bad" would go. */
const CODE = /\b(?=\w*\d)[2-9A-HJKMNP-TV-Z]{3}(?:[- ](?=\w*\d))?[2-9A-HJKMNP-TV-Z]{3}\b/gi;
/** Looks ahead only, so "the KQW XHT" is also tried from its second word. */
const MAYBE_MEMBER_ID = /\b(?=([2-9A-HJKMNP-TV-Z]{3}[-\s]?[2-9A-HJKMNP-TV-Z]{3})\b)/gi;
const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;
const SENTENCE_START = /(?:^|[.!?…\n])[\s"'“‘(]*$/u;
const AFTER_TITLE = /\b(?:mr|mrs|ms|miss|dr)\.\s*$/i;
/** Capitalised in mid-sentence without being a name: "I'm", "Monday". */
const NOT_A_NAME = /^(?:I['’].*|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?)$/;
/** Names that are also words of a review: treated as any other word, or "I will never" would lose its "will". */
const ALSO_A_WORD = new Set(
  (
    "an art bean best bill bitter black bland brown can chase cook cross day do early english fish frank good grace " +
    "grant gray green grey grim hard he hope in joy june just king lamb lane large little long " +
    "love low major man many mark may me miles moody my new no noble old olive page penny pepper poor price pride " +
    "read rice rich rose rude rush savage sharp she short slack small so son stone strong sue summer sweet the to " +
    "tray wait walker want way white will wise wood you young"
  ).split(" "),
);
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
export function redactNote(
  note: string,
  customer: { fullName: string; memberId: MemberId },
): string {
  const own = new Set(
    (plainText(customer.fullName).match(WORD) ?? [])
      .flatMap((w) => fold(w).split("-"))
      .filter((part) => part.length > 1 && !ALSO_A_WORD.has(part)),
  );
  const isName = (word: string, before: string): boolean =>
    fold(word)
      .split("-")
      .some((part) => own.has(part)) ||
    (/^\p{Lu}.*\p{Ll}/u.test(word) &&
      !NOT_A_NAME.test(word) &&
      (!SENTENCE_START.test(before) || AFTER_TITLE.test(before)));

  // Cut here: NFKC can make the note longer.
  const plain = plainText(note).trim().slice(0, NOTE_MAX);
  const text = [...plain.matchAll(MAYBE_MEMBER_ID)]
    .map(([, id = ""]) => id)
    .filter((id) => normaliseMemberId(id) === customer.memberId)
    .reduce((rest, id) => rest.replaceAll(id, "[private]"), plain)
    .replace(EMAIL_OR_HANDLE, "[private]")
    .replace(POSTCODE, "[private]")
    .replace(PHONE, "[private]")
    // "3pm-5pm" and "25secs" are no codes: no letter comes right before a digit.
    .replace(CODE, (m) => (/[a-z]\d/i.test(m) ? "[private]" : m))
    .replace(WORD, (word, at: number, all: string) =>
      isName(word, all.slice(0, at)) ? "[name]" : word,
    );
  return /[\p{L}\p{N}]/u.test(text.replace(PLACEHOLDER, "")) ? text : "";
}
