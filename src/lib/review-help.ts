import { z } from "zod";

/**
 * Review help's drafts per customer per UK day (P3-02b, security design check HIGH-1; SECURITY §6 "5 / day / user").
 * Shared by the admin card's form and the server. The database refuses anything outside these bounds too (trigger
 * `content_settings_review_help_daily_valid`), so a bad write can never silently fall back to the default.
 */
export const REVIEW_HELP_DAILY = { min: 1, max: 20, fallback: 5 } as const;

export const REVIEW_HELP_DAILY_MESSAGE = "Enter a whole number from 1 to 20.";

export const reviewHelpDailyInput = z
  .object({
    perUser: z
      .number({ error: REVIEW_HELP_DAILY_MESSAGE })
      .int(REVIEW_HELP_DAILY_MESSAGE)
      .min(REVIEW_HELP_DAILY.min, REVIEW_HELP_DAILY_MESSAGE)
      .max(REVIEW_HELP_DAILY.max, REVIEW_HELP_DAILY_MESSAGE),
  })
  .strict();

/** A stored value: missing or invalid gives the default of 5. */
export function parseReviewHelpDaily(value: unknown): number {
  const parsed = reviewHelpDailyInput.shape.perUser.safeParse(value);
  return parsed.success ? parsed.data : REVIEW_HELP_DAILY.fallback;
}

/** "12" in the form → 12; null when it isn't a whole number in the bounds. */
export function textToReviewHelpDaily(text: string): number | null {
  const v = text.trim();
  if (!/^\d{1,2}$/.test(v)) return null;
  const n = Number(v);
  return n >= REVIEW_HELP_DAILY.min && n <= REVIEW_HELP_DAILY.max ? n : null;
}
