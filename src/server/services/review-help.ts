import "server-only";
import { chipsById, NO_DRAFT } from "@/lib/feedback";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { AiUnavailableError, draftReview, worstCaseMicros } from "@/server/integrations/ai";
import { log } from "@/server/log";
import { type Reviewer, readOwnReviewer } from "@/server/repos/review-help";
import { filterDraft } from "@/server/review-help/filter";
import { redactNote } from "@/server/review-help/redact";
import { AI_HELP_OFF, withAiBudget } from "./ai-budget";
import { aiDailyCapPence } from "./ai-cap";
import { FEEDBACK_MESSAGES } from "./feedback";
import { isEnabled } from "./flags";
import { TAKES_REQUESTS } from "./point-requests";

export const REVIEW_HELP_MESSAGES = {
  notAdult: "AI help is only for customers who have confirmed they are 18 or over.",
  nothingToSay: "Pick a phrase or write a few words first.",
} as const;

const isAdult = (r: Reviewer): boolean => r.isAdultConfirmed && r.adultConfirmedAt !== null;

/** Whether the review sheet shows "Help me write it": the flag is on and the member is 18+, whatever they rate. */
export async function offersReviewHelp(scope: CustomerScope, shopId: string): Promise<boolean> {
  if (!(await isEnabled("ai_review_help"))) return false;
  const reviewer = await readOwnReviewer(scope, shopId);
  return reviewer !== null && isAdult(reviewer);
}

/**
 * "Help me write it" (P3-02, plan `docs/phases/P3-02-plan.md` §2): the customer's own phrases and note, put into words.
 * The same for every rating (COMPLIANCE §1). Nothing is stored, and no transaction is open during the provider's call.
 */
export async function draftOwnReview(
  scope: CustomerScope,
  input: { shopId: string; stars: number; chips: readonly string[]; note: string },
): Promise<{ draft: string }> {
  if (!(await isEnabled("ai_review_help"))) throw new AppError("UNAVAILABLE", AI_HELP_OFF);
  const reviewer = await readOwnReviewer(scope, input.shopId);
  if (!reviewer) throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.notMember);
  if (!TAKES_REQUESTS.has(reviewer.shopStatus))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.shopAway);
  if (!isAdult(reviewer)) throw new AppError("FORBIDDEN", REVIEW_HELP_MESSAGES.notAdult);

  const request = {
    stars: input.stars,
    chips: chipsById(input.chips).map((c) => c.label),
    note: redactNote(input.note, reviewer.fullName),
  };
  if (request.chips.length === 0 && !request.note)
    throw new AppError("VALIDATION", REVIEW_HELP_MESSAGES.nothingToSay);

  const budget = { capPence: await aiDailyCapPence(), worstCaseMicros: worstCaseMicros(request) };
  let draft = "";
  try {
    draft = await withAiBudget(scope, budget, async () => {
      const { text, costMicros } = await draftReview(request);
      return { value: filterDraft(text), costMicros };
    });
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) throw err;
    log().warn({ reason: err.message }, "AI review help: no draft from the provider");
  }
  if (!draft) throw new AppError("UNAVAILABLE", NO_DRAFT);
  return { draft };
}
