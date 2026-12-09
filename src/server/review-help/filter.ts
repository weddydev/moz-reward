import "server-only";
import { NOTE_MAX } from "@/lib/feedback";

/** Emails and @handles. */
export const EMAIL_OR_HANDLE = /\S+@\S+|@[\p{L}\p{N}_]+/gu;
/** Seven digits or more, however they are spaced. */
export const PHONE = /\+?\(?\p{Nd}(?:[\s().\-–/]{0,3}\p{Nd}){6,}/gu;

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const CLOCK = String.raw`(?:[01]?\d|2[0-3])\.[0-5]\d`;
/** A whole run that is a date (`12/11/2026`) or a time range (`10.30 - 11.45`): kept, it can't be dialled. */
const DATE_OR_TIMES = new RegExp(
  String.raw`^(?:${DAY}([/.\-])${MONTH}\1(?:19|20)\d\d|${CLOCK}\s?[-–]\s?${CLOCK})$`,
);

/** One spelling per character, without the invisible ones (control, bidi, zero-width): full-width digits become digits. */
export const plainText = (text: string): string =>
  text.normalize("NFKC").replace(/(?![\t\n\r])[\p{Cc}\p{Cf}\p{Me}\p{Variation_Selector}]/gu, "");

/** Far more than a note (500 characters); keeps the patterns below fast on a runaway input. */
const MAX_DRAFT = 2_000;
const TAG_OR_PLACEHOLDER = /<[^<>]*>|\[[^[\]]*\]/g;
const LINK = /[a-z][a-z\d+.-]*:\/\/\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+(?:[/?#:]\S*)?/giu;
/** Four dotted numbers (an IPv4 address), with any port or path: a link without a name. */
const IPV4 = /(?<![\p{N}.])\p{Nd}{1,3}(?:\.\p{Nd}{1,3}){3}(?![\p{N}])(?:[/?#:]\S*)?/gu;
/** Browsers read these as the dot in a host name (NFKC leaves "。" as it is and turns "｡" into it). */
const HOST_DOT = /\u3002/g;
const EMOJI = /\p{Extended_Pictographic}\p{Emoji_Modifier}?|\p{Regional_Indicator}{2}/gu;

/** Text as it may go into the customer's note: plain text that always fits (P3-02; the 60-word limit is the writer's). Runs on every draft, whole. */
export function filterDraft(draft: string): string {
  let emojis = 0;
  // Removed text leaves a space: joining what is left could make a new link.
  const words = plainText(draft.slice(0, MAX_DRAFT))
    .replace(EMAIL_OR_HANDLE, " ")
    .replace(TAG_OR_PLACEHOLDER, " ")
    .replace(HOST_DOT, ".")
    .replace(LINK, " ")
    .replace(IPV4, " ")
    .replace(PHONE, (run) => (DATE_OR_TIMES.test(run) ? run : " "))
    .replace(/[<>[\]*_`#~]/g, " ")
    .replace(EMOJI, (emoji) => (emojis++ === 0 ? emoji : " "))
    .replace(/\s+(?=[.,!?](?:\s|$))/g, "")
    .split(/\s+/)
    .filter(Boolean);
  while (words.join(" ").length > NOTE_MAX) words.pop();
  return words.join(" ");
}
