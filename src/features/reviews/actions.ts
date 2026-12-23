"use server";

import { revalidatePath } from "next/cache";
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
  handler: async (input, scope, { tx, afterCommit }) => {
    if (!tx) throw new Error("feedback.send runs in a transaction");
    const sent = await sendFeedback(scope, input, tx);
    // "Your feedback" on the shop page shows it at once, without a reload (human, 23 Dec 2026).
    afterCommit(() => {
      revalidatePath("/shops/[id]", "page");
    });
    return sent;
  },
});
