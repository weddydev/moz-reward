"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireCustomer } from "@/server/authz";
import { sendFeedback } from "@/server/services/feedback";
import { sendFeedbackInput } from "./input";

/** "Send to the shop privately" (P3-01). The member is the session user; a retry sends the same key. */
export const sendFeedbackAction = defineAction({
  name: "feedback.send",
  input: sendFeedbackInput,
  authorize: (_input, p) => requireCustomer(p),
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  transaction: true,
  handler: async (input, scope, { tx }) => {
    if (!tx) throw new Error("feedback.send runs in a transaction");
    return sendFeedback(scope, input, tx);
  },
});
