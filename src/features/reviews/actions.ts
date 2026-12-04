"use server";

import { z } from "zod";
import { FEEDBACK_CHIPS, NOTE_MAX } from "@/lib/feedback";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { sendFeedback } from "@/server/services/feedback";

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** "Send to the shop privately" (P3-01). The member is the session user; a retry sends the same key. */
export const sendFeedbackAction = defineAction({
  name: "feedback.send",
  input: z
    .object({
      shopId: uuid,
      stars: z.number().int().min(1).max(5),
      chips: z.array(z.enum(FEEDBACK_CHIPS.map((c) => c.id))).max(FEEDBACK_CHIPS.length),
      note: z.string().max(NOTE_MAX),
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
