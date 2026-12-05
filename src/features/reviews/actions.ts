"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { REVIEW_INPUT, sendFeedback } from "@/server/services/feedback";

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** "Send to the shop privately" (P3-01). The member is the session user; a retry sends the same key. */
export const sendFeedbackAction = defineAction({
  name: "feedback.send",
  input: z
    .object({
      ...REVIEW_INPUT,
      receiptId: uuid.nullable(),
      // Optional: feedback queued offline before P3-02 has no such field.
      aiUsed: z.boolean().default(false),
      idempotencyKey: uuid,
    })
    .strict(),
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }) => {
    if (!tx) throw new Error("feedback.send runs in a transaction");
    return sendFeedback(scope, input, tx);
  },
});
