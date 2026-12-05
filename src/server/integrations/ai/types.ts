import "server-only";

/** What the customer gave (P3-02): the stars, the labels of the chosen chips and their note. */
export type ReviewDraft = { stars: number; chips: readonly string[]; note: string };

/** `text` is empty when the provider gave no usable answer; `costMicros` (micro-pounds) is missing when unknown. */
export type DraftAnswer = { text: string; costMicros?: number | undefined };

export interface ReviewAssistant {
  draft(request: ReviewDraft): Promise<DraftAnswer>;
}

/** The provider failed. The message is a status or a short code, never the note, the answer or the key. */
export class AiUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "AiUnavailableError";
  }
}
