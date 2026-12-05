import "server-only";
import { draftWriter } from "./draft-writer";
import type { DraftAnswer, ReviewDraft } from "./types";

/**
 * Review help's drafts (P3-02b, DECISIONS 5 Dec "H-63/H-64"): written on our own server by `draftWriter`; nothing is
 * sent anywhere. A paid model could be added later as one more `ReviewAssistant` adapter chosen here.
 */
export const draftReview = async (request: ReviewDraft): Promise<DraftAnswer> =>
  draftWriter.draft(request);
