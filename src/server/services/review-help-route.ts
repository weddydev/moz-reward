import "server-only";
import { z } from "zod";
import { defineRoute } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { REVIEW_INPUT } from "./feedback";
import { draftOwnReview } from "./review-help";

/**
 * `POST /api/me/review-help` (P3-02). A route, not a server action: Next.js runs a page's server actions one at a
 * time, so "Send to the shop privately" would wait for a slow draft. Not transactional: no database connection is held
 * while the AI provider answers.
 */
export const draftReviewRoute = defineRoute({
  name: "reviews.draft",
  input: z.object(REVIEW_INPUT).strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  maxBodyBytes: 4096,
  headers: { "Cache-Control": "private, no-store" },
  handler: (input, scope) => draftOwnReview(scope, input),
});
