"use server";

import { z } from "zod";
import { NOTE_MAX } from "@/lib/feedback";
import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { replyToFeedback } from "@/server/services/feedback-inbox";

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** The shop's one reply to a customer's private feedback (P3-03): owner and staff. */
export const replyToFeedbackAction = defineAction({
  name: "feedback.reply",
  input: z
    .object({ shopId: uuid, feedbackId: uuid, body: z.string().trim().min(1).max(NOTE_MAX) })
    .strict(),
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: ({ feedbackId, body }, scope, { ip }) =>
    replyToFeedback(scope, { feedbackId, body, ip }),
});
