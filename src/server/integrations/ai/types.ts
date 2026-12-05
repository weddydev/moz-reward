import "server-only";

/** What the customer gave (P3-02): the stars, the labels of the chosen chips and their note. */
export type ReviewDraft = { stars: number; chips: readonly string[]; note: string };

/** `text` is empty when no usable draft could be made; `costMicros` (micro-pounds) is 0 for the built-in writer. */
export type DraftAnswer = { text: string; costMicros?: number | undefined };

/** One way of writing a draft; the built-in writer is the only one (a paid model would be another adapter). */
export interface ReviewAssistant {
  draft(request: ReviewDraft): Promise<DraftAnswer>;
}
