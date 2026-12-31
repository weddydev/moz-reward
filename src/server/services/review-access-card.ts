import "server-only";
import type { ReviewAccessCardData } from "@/lib/review-access";
import { reviewAccessState } from "@/server/auth/review-access";
import type { AdminScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";

const READERS = new Set(["owner", "moderator"]);

/**
 * The "Google Play reviewers" card on /admin/content (W7, C-327). Owner and moderator read it; only the owner may turn
 * it on, off or renew it (`setFeatureFlag` and RLS decide again).
 */
// admin-scope: global configuration with no shop rows; reading it isn't an admin.read of anyone's data
export async function readReviewAccessCard(
  scope: AdminScope,
  now?: number,
): Promise<ReviewAccessCardData> {
  if (!READERS.has(scope.role)) throw new AppError("FORBIDDEN");
  const s = await reviewAccessState(now);
  return {
    state: s.state,
    until: s.state === "open" ? s.until.toISOString() : null,
    reason: s.state === "open" ? null : s.reason,
    version: s.version,
    editable: scope.role === "owner",
  };
}
