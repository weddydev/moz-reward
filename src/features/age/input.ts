import { z } from "zod";
import { AGE_CLEAR_REASONS } from "@/lib/age";

/**
 * Inputs of the 18+ actions (P4-03 plan §4): strict objects. The month and year are loose ranges here; the database
 * (`customer_confirm_adult`) decides whether the answer is valid against this London month and never stores it.
 */
export const confirmAdultInput = z
  .object({
    year: z.number().int().min(1).max(9999),
    month: z.number().int().min(1).max(12),
  })
  .strict();

export const clearAgeRefusalInput = z
  .object({
    userId: z.uuid().transform((id) => id.toLowerCase()),
    reason: z.enum(AGE_CLEAR_REASONS),
  })
  .strict();
