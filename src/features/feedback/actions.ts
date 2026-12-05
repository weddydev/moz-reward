"use server";

import { z } from "zod";
import { NOTE_MAX } from "@/lib/feedback";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import { markFeedbackAlertsRead } from "@/server/repos/notifications";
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

/** Clears the caller's own low-rating alerts at one shop. Notices belong to the person, so the write is theirs. */
export const markFeedbackAlertsReadAction = defineAction({
  name: "feedback.alerts-read",
  input: z.object({ shopId: uuid }).strict(),
  authorize: async ({ shopId }, p) => {
    await requireShopRole(shopId, ["owner", "staff"], p);
    return requireCustomer(p);
  },
  rateLimit: { max: 60, windowSec: 60, failMode: "open" },
  handler: async ({ shopId }, scope) => {
    await markFeedbackAlertsRead(scope, shopId);
    return { read: true };
  },
});
