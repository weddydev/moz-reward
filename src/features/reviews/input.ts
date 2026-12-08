import { z } from "zod";
import { REVIEW_INPUT } from "@/server/services/feedback";

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** "Send to the shop privately" (P3-01). The phone's offline queue keeps this action's own input shape. */
export const sendFeedbackInput = z
  .object({
    ...REVIEW_INPUT,
    receiptId: uuid.nullable(),
    // Optional: feedback queued offline before P3-02 has no such field.
    aiUsed: z.boolean().default(false),
    idempotencyKey: uuid,
  })
  .strict();

/** What the sheet sends and the queue keeps (P3-14: derived, so the two can't drift). */
export type FeedbackInput = z.input<typeof sendFeedbackInput>;
