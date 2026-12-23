import { z } from "zod";

/**
 * Inputs of the forgotten password pages (P5-14): strict objects, every string capped. A token of the wrong shape passes
 * here, so the service gives it the one answer of every dead link; the password's own rules (12 to 128, the breach list)
 * are the service's too, with their own words.
 */
export const requestPasswordResetInput = z
  .object({
    email: z
      .string()
      .trim()
      .max(254, "Enter a valid email address, like name@example.com.")
      .pipe(z.email("Enter a valid email address, like name@example.com.")),
    turnstileToken: z.string().max(4096),
  })
  .strict();

export const completePasswordResetInput = z
  .object({ token: z.string().max(128), password: z.string().max(256) })
  .strict();
