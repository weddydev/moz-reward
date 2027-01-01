import {
  ACTION_REASON_MAX,
  ACTION_REASON_MIN,
  ACTIONS_BY_KIND,
  type DecisionAction,
  type ModerationAction,
  type ModerationItemKind,
  type ModerationSource,
  reasonRequired,
  slaLeftMs,
} from "@/lib/moderation/policy";
import { REMOVE_REASON } from "@/lib/offers/claims";
import { memberIdText } from "../customers/view";

/**
 * The admin moderation screens' words and small rules (P4-04 plan §4.2): the queue's SLA badge, filter links, labels
 * and which decision buttons each kind of item gets. Pure and client-safe, for its unit test.
 */

export const MODERATION_PATH = "/admin/moderation";

export const QUEUE_TABS = ["queue", "appeals", "offers"] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];
export const QUEUE_TAB_LABELS: Readonly<Record<QueueTab, string>> = {
  queue: "Queue",
  appeals: "Appeals",
  offers: "Live offers",
};

const KIND_LABELS: Readonly<Record<ModerationItemKind, string>> = {
  listing: "Listing",
  seller: "Seller",
  feedback: "Feedback",
  offer: "Offer",
  private_offer_flag: "Private offer flag",
};
export const kindLabel = (k: ModerationItemKind): string => KIND_LABELS[k];

/**
 * The Appeals tab's tag for what was appealed (P4-A close QA Q9): a suspension is "Suspension" whatever item it came
 * from (a listing's strike can suspend the seller); otherwise the item's kind.
 */
export const appealTag = (a: { action: ModerationAction; itemKind: ModerationItemKind }): string =>
  a.action === "suspend" ? "Suspension" : kindLabel(a.itemKind);

const SOURCE_LABELS: Readonly<Record<ModerationSource, string>> = {
  keyword: "Keyword hold",
  new_seller: "New seller's first listings",
  report: "Reported",
  on_sight: "Opened by a moderator",
  flag: "Flagged by a member",
};
export const sourceLabel = (s: ModerationSource): string => SOURCE_LABELS[s];

const ACTION_LABELS: Readonly<Record<ModerationAction, string>> = {
  approve: "Approved",
  remove: "Removed",
  warn: "Warned",
  suspend: "Suspended",
  dismiss: "Dismissed",
  appeal_grant: "Appeal granted",
  appeal_deny: "Appeal refused",
  lift: "Suspension lifted",
};
export const actionLabel = (a: ModerationAction): string => ACTION_LABELS[a];

export type SlaBadge = { text: string; tone: "ok" | "warning" | "danger" };

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
/** The last hours before the review is due show as a warning. */
const SLA_WARNING_HOURS = 6;

const span = (ms: number): string =>
  ms < HOUR_MS
    ? `${String(Math.max(1, Math.floor(ms / MIN_MS)))} min`
    : `${String(Math.floor(ms / HOUR_MS))} h`;

/** D1: time left before the 48-hour review is due, in real hours (a clock change moves nothing). */
export function slaBadge(dueAt: Date, now: Date): SlaBadge {
  const left = slaLeftMs(dueAt, now);
  if (left <= 0) return { text: `Overdue by ${span(-left)}`, tone: "danger" };
  return {
    text: `${span(left)} left`,
    tone: left <= SLA_WARNING_HOURS * HOUR_MS ? "warning" : "ok",
  };
}

export type QueueFilter = {
  kind?: ModerationItemKind | null;
  status?: "open" | "decided";
  breached?: boolean;
};

/** The queue's address for a filter (default values left out) and, for the next page, its cursor. */
export function queueHref(f: QueueFilter, before?: string): string {
  const p = new URLSearchParams();
  if (f.kind) p.set("kind", f.kind);
  if (f.status === "decided") p.set("status", "decided");
  if (f.breached) p.set("sla", "breached");
  if (before) p.set("before", before);
  const q = p.toString();
  return q ? `${MODERATION_PATH}?${q}` : MODERATION_PATH;
}

export const appealsHref = (status: "open" | "decided", before?: string): string => {
  const p = new URLSearchParams({ tab: "appeals" });
  if (status === "decided") p.set("status", "decided");
  if (before) p.set("before", before);
  return `${MODERATION_PATH}?${p.toString()}`;
};

/** A reporter as moderators see them (to spot abuse): first name and member ID; never shown to the seller. */
export function reporterLabel(r: { fullName: string | null; memberId: string | null }): string {
  const first = r.fullName?.trim().split(/\s+/)[0];
  if (!first || !r.memberId) return "Erased account";
  return `${first} · ${memberIdText(r.memberId)}`;
}

export type DecisionButton = {
  action: DecisionAction;
  label: string;
  reasoned: boolean;
  destructive: boolean;
};

const BUTTON_LABELS: Readonly<Record<DecisionAction, string>> = {
  approve: "Approve",
  remove: "Remove",
  warn: "Warn",
  suspend: "Suspend seller",
  dismiss: "Dismiss",
};

/**
 * `held`: a listing waiting for review (pending, never live), where the definer answers `held` to Warn and Suspend:
 * only Approve, Remove and Dismiss are offered (P4-A close C1).
 */
export function decisionButtons(kind: ModerationItemKind, held = false): DecisionButton[] {
  const actions = ACTIONS_BY_KIND[kind].filter(
    (a) => !(held && kind === "listing" && (a === "warn" || a === "suspend")),
  );
  return actions.map((action) => ({
    action,
    label: kind === "seller" && action === "suspend" ? "Suspend" : BUTTON_LABELS[action],
    reasoned: reasonRequired(action),
    destructive: action === "remove" || action === "suspend",
  }));
}

/** An offer goes by P3-06's removal (the shop reads the reason: 10–300); every other reason 3–500. */
export function removeReasonBounds(
  kind: ModerationItemKind,
  action: DecisionAction,
): { min: number; max: number } {
  if ((kind === "offer" || kind === "private_offer_flag") && action === "remove")
    return { min: REMOVE_REASON.min, max: REMOVE_REASON.max };
  return { min: ACTION_REASON_MIN, max: ACTION_REASON_MAX };
}
