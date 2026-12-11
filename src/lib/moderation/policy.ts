/**
 * P4-04 moderation policy (PRODUCT §13, §16; COMPLIANCE §4; plan `docs/phases/P4-04-plan.md` §1.1, §2, §5). Pure
 * and client-safe: the schema's enums, the report sheet's chips, the SLA timer and P4-05's Reporting page all read
 * these, so the numbers live once. The database repeats the limits in CHECKs and in the definers (migration 0127).
 */

/** D1: a report is reviewed within this many hours (acknowledgement copy, SLA timer, P4-05's Reporting page). */
export const REPORT_REVIEW_HOURS = 48;
/** D2: the 3rd active strike suspends the seller from the marketplace automatically, once. */
export const STRIKES_TO_SUSPEND = 3;
/** D4: an appeal may be made up to this many days after the action. */
export const APPEAL_WINDOW_DAYS = 30;
/** D9: moderation records are kept this many years after the item is decided (Online Safety Act records). */
export const MODERATION_RETENTION_YEARS = 2;

export const REPORT_DETAILS_MAX = 500;
export const APPEAL_TEXT_MAX = 1000;
export const ACTION_REASON_MIN = 3;
export const ACTION_REASON_MAX = 500;

export const MODERATION_ITEM_KINDS = [
  "listing",
  "seller",
  "feedback",
  "offer",
  "private_offer_flag",
] as const;
export type ModerationItemKind = (typeof MODERATION_ITEM_KINDS)[number];

/** Why an item is in the queue: a keyword hold, a new seller's first 3, a report, a moderator's own find, a P3-06 flag. */
export const MODERATION_SOURCES = ["keyword", "new_seller", "report", "on_sight", "flag"] as const;
export type ModerationSource = (typeof MODERATION_SOURCES)[number];

export const MODERATION_ITEM_STATUSES = ["open", "decided"] as const;
export type ModerationItemStatus = (typeof MODERATION_ITEM_STATUSES)[number];

/** Every reason a report may give (the DB enum); `REPORT_REASONS` says which apply to which target. */
export const REPORT_REASON_VALUES = [
  "prohibited_item",
  "scam",
  "misleading",
  "offensive",
  "contact_details",
  "harassment",
  "impersonation",
  "abusive",
  "personal_info",
  "spam",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASON_VALUES)[number];

/** What can be reported (D6): a private offer flag is P3-06's own path, never a report. */
export const REPORT_KINDS = ["listing", "seller", "offer", "feedback"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** §5: the reason chips per target, in display order. */
export const REPORT_REASONS: Readonly<Record<ReportKind, readonly ReportReason[]>> = {
  listing: ["prohibited_item", "scam", "misleading", "offensive", "contact_details", "other"],
  offer: ["prohibited_item", "scam", "misleading", "offensive", "contact_details", "other"],
  seller: ["scam", "harassment", "impersonation", "other"],
  feedback: ["abusive", "personal_info", "spam", "other"],
};

export const REPORT_STATUSES = ["open", "upheld", "dismissed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const MODERATION_ACTIONS = [
  "approve",
  "remove",
  "warn",
  "suspend",
  "dismiss",
  "appeal_grant",
  "appeal_deny",
  "lift",
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** A moderator's decision on an open item (the appeal and lift actions have their own paths). */
export const DECISION_ACTIONS = ["approve", "remove", "warn", "suspend", "dismiss"] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

/** Actions that need a reason (shown to the seller) and can be appealed; each adds a strike on a listing or seller. */
export const REASONED_ACTIONS = ["remove", "warn", "suspend"] as const;

/** Which decisions apply to which kind of item (the definer refuses the rest as `invalid`). */
export const ACTIONS_BY_KIND: Readonly<Record<ModerationItemKind, readonly DecisionAction[]>> = {
  listing: ["approve", "remove", "warn", "suspend", "dismiss"],
  seller: ["warn", "suspend", "dismiss"],
  feedback: ["remove", "dismiss"],
  offer: ["remove", "dismiss"],
  private_offer_flag: ["remove", "dismiss"],
};

export const APPEAL_STATUSES = ["open", "granted", "denied"] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];

export function reasonRequired(action: DecisionAction | "appeal_deny"): boolean {
  return action === "appeal_deny" || (REASONED_ACTIONS as readonly string[]).includes(action);
}

export function reportReasonAllowed(kind: ReportKind, reason: string): reason is ReportReason {
  return (REPORT_REASONS[kind] as readonly string[]).includes(reason);
}

const HOUR_MS = 3_600_000;

/**
 * D1: when a report's review is due: 48 hours after the report, counted in real time (UTC), so a clock change in
 * between moves nothing; the London display then shows the local time (the database sets the same, `now() + 48 h`).
 */
export const slaDueAt = (reportedAt: Date): Date =>
  new Date(reportedAt.getTime() + REPORT_REVIEW_HOURS * HOUR_MS);

/** Milliseconds left before the review is due (negative: breached). */
export const slaLeftMs = (dueAt: Date, now: Date): number => dueAt.getTime() - now.getTime();
