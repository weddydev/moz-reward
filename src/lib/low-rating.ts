/** The one rule that reads a rating (COMPLIANCE §1): 1 or 2 stars alert the shop. It never reaches the customer. */
export const LOW_RATING_MAX = 2;
export const isLowRating = (stars: number): boolean => stars <= LOW_RATING_MAX;

/**
 * Flood cap (P3-14, P3-A close review; security review): a shop hears of the low ratings of at most 30 members a UK
 * day, and of at most 3 from any one member, so one account (a competitor who joined) can't fill the day and silence
 * genuine complaints. Past either, ratings reach the inbox without an alert. Both counts come from the shop's low
 * ratings earlier that UK day (`otherAuthorsToday`: distinct other members; `ownLowToday`: this member's), so a re-run
 * of the job gets the same answer.
 */
export const LOW_RATING_ALERTS_PER_DAY = 30;
export const LOW_RATING_ALERTS_PER_MEMBER = 3;
export const alertsShop = (row: {
  stars: number;
  otherAuthorsToday: number;
  ownLowToday: number;
}): boolean =>
  isLowRating(row.stars) &&
  row.otherAuthorsToday < LOW_RATING_ALERTS_PER_DAY &&
  row.ownLowToday < LOW_RATING_ALERTS_PER_MEMBER;

/** The alert's dedupe key: each team member once per piece of feedback (the job and the E2E stand-in). */
export const feedbackAlertKey = (feedbackId: string): string => `feedback-alert:${feedbackId}`;
