import { z } from "zod";
import { NOTE_MAX } from "@/lib/feedback";

const uuid = z.uuid().transform((id) => id.toLowerCase());

/** `feedback.reply`'s input (P3-03). Its own module because a "use server" file exports only actions; the body's
 * messages reach the reply form as they are, so they are written for the shop (P3-A close QA). */
export const replyInput = z
  .object({
    shopId: uuid,
    feedbackId: uuid,
    body: z
      .string()
      .trim()
      .min(1, "Write your reply first.")
      .max(NOTE_MAX, `Keep your reply to ${String(NOTE_MAX)} characters or fewer.`),
  })
  .strict();
