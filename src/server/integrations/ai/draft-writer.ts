import "server-only";
import { NOTE_MAX } from "@/lib/feedback";
import { filterDraft } from "@/server/review-help/filter";
import type { ReviewAssistant, ReviewDraft } from "./types";

/**
 * Review help without any outside service (P3-02b, DECISIONS "H-63/H-64"): the draft is put together on our server
 * from what the customer gave, and nothing else. "N out of 5." first, then one plain sentence per chosen chip in list
 * order, then their note as they wrote it (after the filter). No sentence says anything they didn't choose or write,
 * and nothing depends on the rating except the number itself (COMPLIANCE §1; P3-01's AST test lists this file).
 */

export const DRAFT_MAX_WORDS = 60;

/**
 * One plain sentence per default chip label (`FEEDBACK_CHIPS`, the `review_chips` default); low-rating chips as
 * plainly as the rest. A chip an admin adds or relabels (P4-09) reads as its own label: "Cosy sofas."
 */
export const FRAGMENTS: Readonly<Record<string, string>> = {
  "Friendly staff": "The staff were friendly.",
  "Great coffee": "The coffee was great.",
  "Quick service": "The service was quick.",
  "Cosy space": "It's a cosy space.",
  Clean: "It was clean.",
  "Value for money": "It was good value for money.",
  "Long wait": "The wait was long.",
  "Order wrong": "My order was wrong.",
  "Too noisy": "It was too noisy.",
};

const sentenceFor = (label: string): string => FRAGMENTS[label] ?? `${label}.`;
const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/**
 * The draft, or "" when nothing the customer gave is left. Within 60 words and the note's 500 characters: chip
 * sentences go first (from the end of the list), then N; the note itself is never cut, so a criticism is never lost.
 */
export function writeDraft({ stars, chips, note }: ReviewDraft): string {
  const words = filterDraft(note);
  const sentences = chips.map(sentenceFor);
  if (sentences.length === 0 && !words) return "";
  const rating = `${stars} out of 5.`;
  const join = (parts: readonly string[]): string =>
    [rating, ...parts, words].filter(Boolean).join(" ");
  const fits = (draft: string): boolean =>
    wordCount(draft) <= DRAFT_MAX_WORDS && draft.length <= NOTE_MAX;
  for (let kept = sentences.length; kept > 0; kept--) {
    const draft = join(sentences.slice(0, kept));
    if (fits(draft)) return draft;
  }
  const plain = join([]);
  return plain.length <= NOTE_MAX ? plain : words;
}

export const draftWriter: ReviewAssistant = {
  draft: async (request) => ({ text: writeDraft(request), costMicros: 0 }),
};
