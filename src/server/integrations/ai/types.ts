import "server-only";
import type { ReviewDraft } from "@/server/review-help/prompt";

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
