import type { BadgeTone } from "@/components/ui/Badge";
import { checkSendTime, formatDayTime, parseUkSendTime } from "@/lib/announcements";
import {
  BROADCAST_TEXT,
  type BroadcastDraft,
  type BroadcastDraftInput,
  broadcastDraft,
  plainBroadcastBody,
  plainBroadcastTitle,
} from "@/lib/broadcast-text";

/**
 * The admin Broadcasts page's pure parts (P4-09 step H; plan docs/plans/p4-09.md §5): the composer's preview text and
 * its checks before the step-up (the same rules the server applies, so a code is never asked for a draft it would
 * refuse), and the list's groups and lines. The server re-checks everything (`broadcastDraft`, `checkSendTime`).
 */

export type ComposerFields = {
  title: string;
  body: string;
  when: "now" | "at";
  day: string;
  time: string;
  showDays: number;
};

/** What the preview shows before anything is typed. */
export const PREVIEW_PLACEHOLDER = {
  title: "Your title",
  body: "Your message to every shop team.",
};

/** The banner's text as the server will store it (normalised), or the placeholder while a field is empty. */
export function previewText(f: Pick<ComposerFields, "title" | "body">): {
  title: string;
  body: string;
} {
  return {
    title: plainBroadcastTitle(f.title) || PREVIEW_PLACEHOLDER.title,
    body: plainBroadcastBody(f.body) || PREVIEW_PLACEHOLDER.body,
  };
}

/** The action's draft from the form's fields. */
export const draftOf = (f: ComposerFields): BroadcastDraftInput => ({
  title: f.title,
  body: f.body,
  when:
    f.when === "now"
      ? ({ kind: "now" } as const)
      : ({ kind: "at", day: f.day, time: f.time } as const),
  showDays: f.showDays,
});

export type FieldErrors = Partial<Record<"title" | "body" | "when" | "showDays", string>>;

/**
 * The draft's problems, first per field (empty: none): the shared text rules (length, link-like text) and, for a
 * scheduled one, a UK time that exists, is in the future and at most 30 days ahead.
 */
export function draftProblems(
  f: ComposerFields,
  now: Date,
): { ok: true; draft: BroadcastDraft } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const parsed = broadcastDraft.safeParse(draftOf(f));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (key === "title" || key === "body" || key === "when" || key === "showDays")
        errors[key] ??= issue.message;
    }
  }
  if (f.when === "at" && !errors.when) {
    const at = parseUkSendTime(f.day, f.time);
    const checked = at.ok ? checkSendTime(at.at, now) : at;
    if (!checked.ok) errors.when = checked.message;
  }
  if (!parsed.success || Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, draft: parsed.data };
}

/** "1 day", "7 days": the banner's choices. */
export const SHOW_DAY_OPTIONS = Array.from(
  { length: BROADCAST_TEXT.showDaysMax - BROADCAST_TEXT.showDaysMin + 1 },
  (_, i) => {
    const n = BROADCAST_TEXT.showDaysMin + i;
    return { value: String(n), label: n === 1 ? "1 day" : `${String(n)} days` };
  },
);

// ── the list ────────────────────────────────────────────────────────────────────────────────────────────────

export type BroadcastListRow = {
  id: string;
  title: string;
  body: string;
  status: "scheduled" | "sending" | "sent" | "cancelled";
  sendAt: Date;
  showUntil: Date;
  shopsReached: number;
  recipients: number;
  cancelledAt: Date | null;
  sentAt: Date | null;
};

export type BroadcastGroup = "scheduled" | "sent" | "cancelled";

export const GROUP_TITLES: Readonly<Record<BroadcastGroup, string>> = {
  scheduled: "Scheduled",
  sent: "Sent",
  cancelled: "Cancelled",
};

/** A group's line when it has no rows. */
export const GROUP_EMPTY: Readonly<Record<BroadcastGroup, string>> = {
  scheduled: "Nothing waiting to send.",
  sent: "No broadcasts sent yet.",
  cancelled: "None cancelled.",
};

/** Rows by group, each in the order given (newest first from the server). A send in progress is listed as sent. */
export function groupBroadcasts<T extends Pick<BroadcastListRow, "status">>(
  rows: readonly T[],
): Record<BroadcastGroup, T[]> {
  const out: Record<BroadcastGroup, T[]> = { scheduled: [], sent: [], cancelled: [] };
  for (const r of rows) {
    out[
      r.status === "scheduled" ? "scheduled" : r.status === "cancelled" ? "cancelled" : "sent"
    ].push(r);
  }
  return out;
}

const whole = new Intl.NumberFormat("en-GB");
const plural = (n: number, one: string, many: string): string =>
  `${whole.format(n)} ${n === 1 ? one : many}`;

/** "250 shops reached · 612 recipients". */
export const reachLine = (r: Pick<BroadcastListRow, "shopsReached" | "recipients">): string =>
  `${plural(r.shopsReached, "shop", "shops")} reached · ${plural(r.recipients, "recipient", "recipients")}`;

/** The row's when line, UK time. */
export function whenLine(r: BroadcastListRow, now: Date): string {
  const at = (d: Date): string => formatDayTime(d, now);
  switch (r.status) {
    case "scheduled":
      return r.sendAt <= now
        ? `Going out now · banner until ${at(r.showUntil)}`
        : `Sends ${at(r.sendAt)} · banner until ${at(r.showUntil)}`;
    case "sending":
      return `Sending now · banner until ${at(r.showUntil)}`;
    case "sent":
      return `Sent ${at(r.sentAt ?? r.sendAt)} · banner until ${at(r.showUntil)}`;
    case "cancelled":
      return `Cancelled ${at(r.cancelledAt ?? r.sendAt)} · was due ${at(r.sendAt)}`;
  }
}

const STATUS_VIEW: Readonly<
  Record<BroadcastListRow["status"], { label: string; tone: BadgeTone }>
> = {
  scheduled: { label: "Scheduled", tone: "happy-hour" },
  sending: { label: "Sending", tone: "open" },
  sent: { label: "Sent", tone: "open" },
  cancelled: { label: "Cancelled", tone: "closed" },
};

/** The row's badge: a due one the sweep hasn't picked up yet already reads as sending. */
export const statusBadge = (
  r: Pick<BroadcastListRow, "status" | "sendAt">,
  now: Date,
): { label: string; tone: BadgeTone } =>
  r.status === "scheduled" && r.sendAt <= now ? STATUS_VIEW.sending : STATUS_VIEW[r.status];

/** Cancel is offered on a scheduled broadcast until its send time (the server decides by the database clock). */
export const canCancel = (r: Pick<BroadcastListRow, "status" | "sendAt">, now: Date): boolean =>
  r.status === "scheduled" && r.sendAt > now;

/** The toast after a create. */
export const createdToast = (when: ComposerFields["when"], sendAt: Date, now: Date): string =>
  when === "now"
    ? "Sending to every active shop now."
    : `Scheduled for ${formatDayTime(sendAt, now)}.`;
