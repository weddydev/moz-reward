import "server-only";
import { NOTE_MAX } from "@/lib/feedback";
import { EMAIL_OR_HANDLE, PHONE, plainText } from "./redact";

/** Far more than a note (500 characters); keeps the patterns below fast on a runaway input. */
const MAX_DRAFT = 2_000;
const TAG_OR_PLACEHOLDER = /<[^<>]*>|\[[^[\]]*\]/g;
const LINK = /[a-z][a-z\d+.-]*:\/\/\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+(?:[/?#:]\S*)?/giu;
const EMOJI = /\p{Extended_Pictographic}\p{Emoji_Modifier}?|\p{Regional_Indicator}{2}/gu;

/** Text as it may go into the customer's note: plain text that always fits (P3-02; the 60-word limit is the writer's). */
export function filterDraft(draft: string): string {
  let emojis = 0;
  // Removed text leaves a space: joining what is left could make a new link.
  const words = plainText(draft.slice(0, MAX_DRAFT))
    .replace(EMAIL_OR_HANDLE, " ")
    .replace(TAG_OR_PLACEHOLDER, " ")
    .replace(LINK, " ")
    .replace(PHONE, " ")
    .replace(/[<>[\]*_`#~]/g, " ")
    .replace(EMOJI, (emoji) => (emojis++ === 0 ? emoji : " "))
    .replace(/\s+(?=[.,!?](?:\s|$))/g, "")
    .split(/\s+/)
    .filter(Boolean);
  while (words.join(" ").length > NOTE_MAX) words.pop();
  return words.join(" ");
}
