import "server-only";
import { env } from "@/server/env";
import type { ReviewDraft } from "@/server/review-help/prompt";
import { assertFakeAllowed } from "../fake-support";
import { fakeAssistant } from "./fake";
import { gemini } from "./gemini";
import type { DraftAnswer, ReviewAssistant } from "./types";

export { fakeAi } from "./fake";
export { worstCaseMicros } from "./gemini";
export { AiUnavailableError } from "./types";

/** Tests never reach the real provider, whatever key is set. */
function assistant(): ReviewAssistant {
  const { APP_ENV, AI_API_KEY } = env();
  if (APP_ENV !== "test" && AI_API_KEY && AI_API_KEY !== "fake") return gemini(AI_API_KEY);
  assertFakeAllowed("AI");
  return fakeAssistant;
}

/** One draft from the provider. Call it only through `withAiBudget`. */
export const draftReview = async (request: ReviewDraft): Promise<DraftAnswer> =>
  assistant().draft(request);
