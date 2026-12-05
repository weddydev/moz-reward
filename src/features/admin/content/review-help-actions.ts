"use server";

import { reviewHelpDailyInput } from "@/lib/review-help";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { setReviewHelpDaily } from "@/server/services/review-help-daily";

/**
 * The admin owner sets review help's drafts per customer per day on Content settings (P3-02b, C-205; design check
 * HIGH-1). Walls: requireAdminRole(['owner']) here, the service's check, RLS (only the owner writes the key) and the
 * trigger (1–20). The flag itself is switched with `setFeatureFlag` (owner only, audited).
 */
export const setReviewHelpDailyAction = defineAction({
  name: "content.review-help.set-daily",
  input: reviewHelpDailyInput,
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: async ({ perUser }, scope, { tx }) => {
    if (!tx) throw new Error("content.review-help.set-daily runs in a transaction");
    return setReviewHelpDaily(scope, perUser, tx);
  },
  audit: (_input, _ctx, { from, to }) => ({
    action: "content.review_help_daily_update",
    entity: "content_setting",
    entityId: "review_help_daily_per_user",
    meta: { from, to },
  }),
});
