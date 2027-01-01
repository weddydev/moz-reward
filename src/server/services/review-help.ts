import "server-only";
import { chipsById, NO_DRAFT } from "@/lib/feedback";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { draftReview } from "@/server/integrations/ai";
import { readOwnAgeState } from "@/server/repos/age";
import { type Reviewer, readOwnReviewer } from "@/server/repos/review-help";
import { filterDraft } from "@/server/review-help/filter";
import { readSetting } from "./content-settings";
import { FEEDBACK_MESSAGES } from "./feedback";
import { isEnabled } from "./flags";
import { TAKES_REQUESTS } from "./point-requests";
import { reviewHelpDailyPerUser } from "./review-help-daily";
import { REVIEW_HELP_OFF, takeDailyDraft } from "./review-help-limit";

export const REVIEW_HELP_MESSAGES = {
  notAdult: "Review help is only for customers who have confirmed they are 18 or over.",
  nothingToSay: "Pick a phrase or write a few words first.",
} as const;

const isAdult = (r: Reviewer): boolean => r.isAdultConfirmed && r.adultConfirmedAt !== null;

/**
 * What the review sheet shows under the note, whatever they rate: "Help me write it" (`on`: the flag is on and the
 * member is 18+), the age question (`ask-age`: on, but they haven't answered it yet), or nothing (`off`, also after an
 * under-18 answer: asking again would invite another answer).
 */
export async function reviewHelpFor(
  scope: CustomerScope,
  shopId: string,
): Promise<"on" | "ask-age" | "off"> {
  // Google's review account is refused a draft (W7, `review-actions.ts`), so it isn't offered one.
  if (scope.userId === REVIEW_USER_ID) return "off";
  if (!(await isEnabled("ai_review_help"))) return "off";
  const reviewer = await readOwnReviewer(scope, shopId);
  if (!reviewer) return "off";
  if (isAdult(reviewer)) return "on";
  return (await readOwnAgeState(scope)).lockedUntil === null ? "ask-age" : "off";
}

/**
 * "Help me write it" (P3-02, plan `docs/phases/P3-02-plan.md` §2; P3-02b): the customer's own phrases and note, put
 * into a short draft on our server. The same for every rating (COMPLIANCE §1). Nothing is stored or sent anywhere, and
 * no transaction is open while it is written. Checks in order: flag, membership and shop, 18+, something to say, then
 * the day's count (so a refusal before it never uses one up).
 */
export async function draftOwnReview(
  scope: CustomerScope,
  input: { shopId: string; stars: number; chips: readonly string[]; note: string },
): Promise<{ draft: string }> {
  if (!(await isEnabled("ai_review_help"))) throw new AppError("UNAVAILABLE", REVIEW_HELP_OFF);
  const reviewer = await readOwnReviewer(scope, input.shopId);
  if (!reviewer) throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.notMember);
  if (!TAKES_REQUESTS.has(reviewer.shopStatus))
    throw new AppError("FORBIDDEN", FEEDBACK_MESSAGES.shopAway);
  if (!isAdult(reviewer)) throw new AppError("FORBIDDEN", REVIEW_HELP_MESSAGES.notAdult);

  const request = {
    stars: input.stars,
    // The live list, retired chips included (P4-09 MUST 6): a phrase chosen just before it was retired still reads.
    chips: chipsById(await readSetting("review_chips"), input.chips).map((c) => c.label),
    note: input.note,
  };
  if (request.chips.length === 0 && !filterDraft(request.note))
    throw new AppError("VALIDATION", REVIEW_HELP_MESSAGES.nothingToSay);

  await takeDailyDraft(scope.userId, await reviewHelpDailyPerUser());
  // The filter runs on the whole draft, whichever adapter wrote it (security design check MEDIUM-3).
  const draft = filterDraft((await draftReview(request)).text);
  if (!draft) throw new AppError("UNAVAILABLE", NO_DRAFT);
  return { draft };
}
