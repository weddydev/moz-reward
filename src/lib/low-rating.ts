/** The one rule that reads a rating (COMPLIANCE §1): 1 or 2 stars alert the shop. It never reaches the customer. */
export const LOW_RATING_MAX = 2;
export const isLowRating = (stars: number): boolean => stars <= LOW_RATING_MAX;

/**
 * Flood cap (P3-14, P3-A close review): a shop hears of its first 30 low ratings of a UK day; the rest reach the
 * inbox without an alert. `earlierLowToday` counts the shop's low ratings earlier that UK day, so a re-run of the
 * job gets the same answer.
 */
export const LOW_RATING_ALERTS_PER_DAY = 30;
export const alertsShop = (row: { stars: number; earlierLowToday: number }): boolean =>
  isLowRating(row.stars) && row.earlierLowToday < LOW_RATING_ALERTS_PER_DAY;

/** The alert's dedupe key: each team member once per piece of feedback (the job and the E2E stand-in). */
export const feedbackAlertKey = (feedbackId: string): string => `feedback-alert:${feedbackId}`;
