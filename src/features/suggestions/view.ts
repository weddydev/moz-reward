import type { BadgeTone } from "@/components/ui/Badge";
import { formatDate, formatIsoDay } from "@/lib/format-date";
import type {
  SuggestionDraft,
  SuggestionKind,
  SuggestionStatus,
  WinbackThreshold,
} from "@/lib/suggestions";
import { daysBetween, shopDate } from "@/lib/time";

/**
 * What the Suggestions page and Overview's preview show (P3-10 step B; PRODUCT §10, §14). Pure, so the words and
 * the order are unit-tested; every date is a calendar day of the shop (none given: the UK).
 */

export const SUGGESTIONS_PATH = "/dashboard/suggestions";
/** The page's sections (Overview's Review links land on them). */
export const SECTION_IDS: Record<SuggestionKind, string> = {
  birthday: "birthdays",
  winback: "winbacks",
};

export const KIND_LABEL: Record<SuggestionKind, string> = {
  birthday: "Birthday",
  winback: "Win-back",
};

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

/** The line under the member's name: when the birthday is, or how long since the last visit. */
export function contextLine(
  row: { kind: SuggestionKind; cycle: string; lastVisitAt: Date | null; joinedAt: Date },
  now: Date,
  country?: string,
): string {
  const today = shopDate(now, country);
  if (row.kind === "birthday") {
    const days = daysBetween(today, row.cycle);
    const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${String(days)} days`;
    return `Birthday ${formatIsoDay(row.cycle)}, ${when}`;
  }
  if (!row.lastVisitAt) return `Joined ${formatDate(row.joinedAt, country)}, no visits since`;
  const days = daysBetween(shopDate(row.lastVisitAt, country), today);
  return `Last visit ${formatDate(row.lastVisitAt, country)}, ${plural(days, "day", "days")} ago`;
}

export const runsText = (validDays: number): string =>
  `Runs for ${plural(validDays, "day", "days")} from sending`;

export const memberLabel = (member: { name: string } | null): string =>
  member?.name ?? "Former member";

type Decided = Exclude<SuggestionStatus, "open">;

const OUTCOMES: Record<Decided, { label: string; tone: BadgeTone; text: string }> = {
  sent: { label: "Sent", tone: "open", text: "Sent as a private offer." },
  skipped: { label: "Skipped", tone: "neutral", text: "Skipped. It won't come back this time." },
  not_sent: {
    label: "Not sent",
    tone: "warning",
    text: "This member no longer accepts offers from you.",
  },
  withdrawn: { label: "Withdrawn", tone: "neutral", text: "They visited since, or left." },
  expired: { label: "Expired", tone: "neutral", text: "The birthday passed." },
};

/** A decided suggestion's badge and plain reason (a "not sent" says so, never looks like a send). */
export const outcomeOf = (status: Decided): { label: string; tone: BadgeTone; text: string } =>
  OUTCOMES[status];

/** Send's answer as a toast: success only when it was sent. */
export const sendToast = (res: {
  status: Decided;
  message: string;
}): { message: string; tone: "success" | "info" } => ({
  message: res.message,
  tone: res.status === "sent" ? "success" : "info",
});

/** The inbox in two groups: birthdays soonest first; win-backs longest away first (their cycle is the last visit). */
export function inboxGroups<T extends { kind: SuggestionKind; cycle: string }>(
  rows: readonly T[],
): Record<SuggestionKind, T[]> {
  const byCycle = (a: T, b: T): number => (a.cycle < b.cycle ? -1 : a.cycle > b.cycle ? 1 : 0);
  return {
    birthday: rows.filter((r) => r.kind === "birthday").sort(byCycle),
    winback: rows.filter((r) => r.kind === "winback").sort(byCycle),
  };
}

export type PreviewLine = { kind: SuggestionKind; title: string; text: string; href: string };

/** Overview's Suggestions card (DESIGN §15 screen 15): one line per kind with drafts waiting. */
export function previewLines(
  counts: Record<SuggestionKind, number>,
  winbackDays: WinbackThreshold,
): PreviewLine[] {
  const out: PreviewLine[] = [];
  if (counts.birthday > 0)
    out.push({
      kind: "birthday",
      title: `${plural(counts.birthday, "birthday", "birthdays")} this week`,
      text: "Surprise them with a special offer.",
      href: `${SUGGESTIONS_PATH}#${SECTION_IDS.birthday}`,
    });
  if (counts.winback > 0)
    out.push({
      kind: "winback",
      title: `${plural(counts.winback, "win-back offer", "win-back offers")} ready`,
      text: `Re-engage customers who haven't visited in ${String(winbackDays)}+ days.`,
      href: `${SUGGESTIONS_PATH}#${SECTION_IDS.winback}`,
    });
  return out;
}

/**
 * A draft as form fields (strings), and the action's input from them (terms as text: the server turns "" into none).
 * The server's zod checks every value; the form only converts.
 */
export type DraftFields = { title: string; description: string; terms: string; validDays: string };
export type DraftInput = { title: string; description: string; terms: string; validDays: number };

export const fieldsOf = (d: SuggestionDraft): DraftFields => ({
  title: d.title,
  description: d.description,
  terms: d.terms ?? "",
  validDays: String(d.validDays),
});

export function draftFromFields(f: DraftFields): DraftInput {
  const days = f.validDays.trim();
  return {
    title: f.title,
    description: f.description,
    terms: f.terms,
    validDays: /^\d{1,3}$/.test(days) ? Number(days) : 0,
  };
}
