import { formatDate } from "@/lib/format-date";
import { sellerNoticeText, sellerNoticeTitle } from "@/lib/moderation/notices";
import {
  APPEAL_WINDOW_DAYS,
  REPORT_DETAILS_MAX,
  reportReasonAllowed,
  type ReportKind,
  type ReportReason,
} from "@/lib/moderation/policy";

/**
 * The customer's moderation screens as pure rules (P4-04 step E, plan §4.3, §5): the report sheet's words and checks
 * (the server action parses the same input with `reportInput`), and what the appeal page shows for an action taken
 * against the seller (`moderation_own_actions`: never the moderator or the reporter).
 */

/** The reason chips' words (plan §5); `REPORT_REASONS` says which a target offers, in order. */
export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>> = {
  prohibited_item: "Prohibited item",
  scam: "Scam or fraud",
  misleading: "Misleading",
  offensive: "Offensive",
  contact_details: "Contact details in the text",
  harassment: "Harassment",
  impersonation: "Pretending to be someone else",
  abusive: "Abusive",
  personal_info: "Personal information",
  spam: "Spam",
  other: "Something else",
};

const SHEET_SUBJECT: Readonly<Record<ReportKind, string>> = {
  listing: "listing",
  seller: "seller",
  offer: "offer",
  feedback: "feedback",
};

export const reportSheetTitle = (kind: ReportKind): string => `Report this ${SHEET_SUBJECT[kind]}`;

export const REPORT_CHOOSE_REASON = "Choose a reason.";
export const REPORT_DETAILS_TOO_LONG = `Keep it to ${String(REPORT_DETAILS_MAX)} characters.`;

/** The sheet's own check before sending (the server checks the same again). */
export function reportFormProblems(form: {
  kind: ReportKind;
  reason: string | null;
  details: string;
}): { reason?: string; details?: string } {
  const out: { reason?: string; details?: string } = {};
  if (form.reason === null || !reportReasonAllowed(form.kind, form.reason))
    out.reason = REPORT_CHOOSE_REASON;
  if (Array.from(form.details.trim()).length > REPORT_DETAILS_MAX)
    out.details = REPORT_DETAILS_TOO_LONG;
  return out;
}

/** One action against the seller, as `moderation_own_actions` gives it (dates as ISO strings for the client). */
export type OwnActionView = {
  actionId: string;
  itemKind: "listing" | "seller";
  targetId: string;
  action: "remove" | "warn" | "suspend";
  reason: string | null;
  createdAt: string;
  appealStatus: "open" | "granted" | "denied" | null;
  appealUntil: string;
  /** A refused appeal's reason, as the moderator wrote it (QA Q1). */
  appealReason: string | null;
};

export type AppealState = "can_appeal" | "open" | "granted" | "denied" | "expired";

export type AppealPageView = {
  title: string;
  /** What happened, in the seller notice's words (without the "appeal within" line). */
  what: string;
  reason: string | null;
  on: string;
  until: string;
  state: AppealState;
  /** Why the appeal was refused (only for a refused one). */
  refusal: string | null;
};

export function appealView(a: OwnActionView, now: number): AppealPageView {
  const notice = { action: a.action, kind: a.itemKind, suspended: false };
  const state: AppealState =
    a.appealStatus ?? (Date.parse(a.appealUntil) > now ? "can_appeal" : "expired");
  return {
    title: sellerNoticeTitle(notice),
    what: sellerNoticeText(notice).replace(/\s*See why and appeal.*$/, ""),
    reason: a.reason,
    on: formatDate(new Date(a.createdAt)),
    until: formatDate(new Date(a.appealUntil)),
    state,
    refusal: state === "denied" ? a.appealReason : null,
  };
}

/** The words for an appeal that isn't open to a new one. */
export const APPEAL_STATE_TEXT: Readonly<Record<Exclude<AppealState, "can_appeal">, string>> = {
  open: "Your appeal is with a moderator who wasn't part of the first decision. We'll let you know the outcome in your inbox.",
  granted: "Your appeal was successful. We removed the strike.",
  denied: "We reviewed your appeal and the decision stands.",
  expired: `The ${String(APPEAL_WINDOW_DAYS)} days to appeal this decision have passed.`,
};

/**
 * My listings (P4-A close QA Q3): each listing's latest removal or warning, newest first as the definer returns them,
 * so a warned live listing shows its warning and appeal link as a removed one does ("appeal from My listings", the
 * complaints page). A seller suspension is the page-wide notice, not a listing line.
 */
export function decisionsByListing(actions: readonly OwnActionView[]): Map<string, OwnActionView> {
  const out = new Map<string, OwnActionView>();
  for (const a of actions)
    if (a.itemKind === "listing" && a.action !== "suspend" && !out.has(a.targetId))
      out.set(a.targetId, a);
  return out;
}
