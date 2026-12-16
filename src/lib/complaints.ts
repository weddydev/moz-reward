import { z } from "zod";
import {
  COMPLAINT,
  COMPLAINT_MESSAGES,
  cleanComplaintText,
  complaintTextLength,
} from "./complaints-base";

export * from "./complaints-base";

/** The complaint form's input (C-314): server-side only, so zod stays out of the form's bundle (P5-08 step D). */
export const complaintInput = z
  .object({
    about: z.enum(COMPLAINT.abouts),
    details: z
      .string()
      .max(COMPLAINT.maxChars * 4)
      .transform(cleanComplaintText)
      .refine((s) => complaintTextLength(s) >= COMPLAINT.minChars, COMPLAINT_MESSAGES.tooShort)
      .refine((s) => complaintTextLength(s) <= COMPLAINT.maxChars, COMPLAINT_MESSAGES.tooLong),
  })
  .strict();
