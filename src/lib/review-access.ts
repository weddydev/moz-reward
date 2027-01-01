/**
 * The "Google Play reviewers" card on /admin/content (W7, C-327; `docs/plans/review-account.md` A3): what the server
 * tells it, and the words for why the sign-in is closed. Shared with the action, which refuses with the same words.
 */

/** The reviewers' page (linked from nowhere) and the endpoint it posts to, under `/api/auth`. */
export const REVIEW_SIGN_IN_PAGE_PATH = "/review-sign-in";
export const REVIEW_SIGN_IN_PATH = "/sign-in/review";

/** Why this server can't let reviewers in, whatever is stored: turning on or renewing is refused. */
export type ReviewAccessBlock = "forced_off" | "no_code";
export type ReviewAccessClosed = ReviewAccessBlock | "no_admin" | "expired";

export type ReviewAccessCardData = {
  /** `closed`: switched on, but nobody can sign in. */
  state: "open" | "off" | "closed";
  /** Open only: when it closes by itself (ISO). */
  until: string | null;
  /** Closed: why. Off: why it can't be turned on here, if so. */
  reason: ReviewAccessClosed | null;
  /** The stored row's version, sent back when turning on or renewing; null without a row. */
  version: string | null;
  editable: boolean;
};

export const REVIEW_ACCESS_WHY: Record<ReviewAccessClosed, string> = {
  forced_off: "This server's settings force it off.",
  no_code: "This server has no valid review code yet.",
  no_admin: "The admin who turned it on no longer has an account.",
  expired: "The 14 days are over.",
};

export const isReviewAccessBlock = (
  reason: ReviewAccessClosed | null,
): reason is ReviewAccessBlock => reason === "forced_off" || reason === "no_code";
