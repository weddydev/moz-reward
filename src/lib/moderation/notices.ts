import { APPEAL_WINDOW_DAYS, REPORT_REVIEW_HOURS, type ReportKind } from "./policy";

/**
 * The words of P4-04's notices (plan §5, §6; D1, D7). Pure and client-safe: the report sheet's acknowledgement and the
 * inbox row say the same thing, and the push copy reads these too. No names, no reasons: the moderator's reason is read
 * on the appeal page, and the seller never learns who reported.
 */

/** §5: the sheet and the inbox say this at once, for every report (also a repeat). */
export const REPORT_ACKNOWLEDGEMENT = `Thanks. We'll review this within ${String(REPORT_REVIEW_HOURS)} hours and let you know the outcome.`;

/** A reported thing in a sentence ("your report about a listing"). */
export const REPORT_SUBJECT: Readonly<Record<ReportKind, string>> = {
  listing: "a listing",
  seller: "a seller",
  offer: "an offer",
  feedback: "some feedback",
};

export type ReportOutcome = "removed" | "actioned" | "no_breach";

const OUTCOME_WORDS: Readonly<Record<ReportOutcome, string>> = {
  removed: "we took it down.",
  actioned: "we took action.",
  no_breach: "it didn't break our rules.",
};

/** The reporter's outcome notice (plan §6). */
export const reportDecidedText = (kind: ReportKind, outcome: ReportOutcome): string =>
  `We reviewed your report about ${REPORT_SUBJECT[kind]}: ${OUTCOME_WORDS[outcome]}`;

/** What a decided report tells its reporter: a removal, another action against the seller, or no breach. */
export function reportOutcomeOf(action: string): ReportOutcome {
  if (action === "remove") return "removed";
  if (action === "warn" || action === "suspend") return "actioned";
  return "no_breach";
}

export type SellerNotice = {
  action: "remove" | "warn" | "suspend";
  kind: "listing" | "seller";
  suspended: boolean;
};

/** The seller's notice title (plan §4.3). */
export function sellerNoticeTitle(n: SellerNotice): string {
  if (n.action === "remove") return "Listing removed";
  if (n.action === "warn") return "Market warning";
  return "Market suspension";
}

/** The seller's notice body: what happened, and the appeal (the link opens the reason and the form). */
export function sellerNoticeText(n: SellerNotice): string {
  const appeal = `See why and appeal within ${String(APPEAL_WINDOW_DAYS)} days.`;
  const what =
    n.action === "remove"
      ? "We removed your listing from the Market."
      : n.action === "warn"
        ? n.kind === "listing"
          ? "We've warned you about one of your listings."
          : "We've warned you about your Market account."
        : "You're suspended from the Market.";
  const also =
    n.suspended && n.action !== "suspend" ? " You're now suspended from the Market." : "";
  return `${what}${also} ${appeal}`;
}

/**
 * The seller's appeal outcome (plan §6). P4-10 (FOLLOWUPS L336, L349): a grant that leaves the listing down because
 * the seller already has 3 live listings says so (`atLimit`); a refusal points to its reason on the appeal page (the
 * moderator's words stay off lock screens).
 */
export function appealDecidedText(granted: boolean, restored: boolean, atLimit = false): string {
  if (!granted) return "We reviewed your appeal and the decision stands. Open it to see why.";
  if (restored)
    return "Your appeal was successful: we removed the strike and your listing is live again.";
  return atLimit
    ? "Your appeal was successful: we removed the strike. You already have 3 live listings, so this one stays down: post it again once one of them ends."
    : "Your appeal was successful: we removed the strike.";
}

/** The page a seller's notice opens: the action's reason and the appeal form (step E). */
export const appealPath = (actionId: string): string => `/market/appeals/${actionId}`;
