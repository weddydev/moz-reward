import { londonDays } from "@/lib/dashboard/kpis";
import { formatDate } from "@/lib/format-date";
import type { InboxQuery, InboxRow } from "@/server/repos/feedback-inbox";

export const INBOX_PATH = "/dashboard/feedback";
export const INBOX_PAGE_SIZE = 25;

/** The inbox's filters, kept in the URL. "all" is no filter. */
export const INBOX_FILTERS = {
  stars: {
    label: "Rating",
    options: [
      { value: "all", label: "Any rating" },
      { value: "5", label: "5 stars" },
      { value: "4", label: "4 stars" },
      { value: "3", label: "3 stars" },
      { value: "2", label: "2 stars" },
      { value: "1", label: "1 star" },
    ],
  },
  days: {
    label: "Date",
    options: [
      { value: "all", label: "Any time" },
      { value: "7", label: "Last 7 days" },
      { value: "30", label: "Last 30 days" },
      { value: "90", label: "Last 90 days" },
    ],
  },
  replied: {
    label: "Reply",
    options: [
      { value: "all", label: "Any reply" },
      { value: "no", label: "No reply" },
      { value: "yes", label: "Replied" },
    ],
  },
} as const;

export type InboxFilter = keyof typeof INBOX_FILTERS;
export type InboxFilters = Record<InboxFilter, string>;
export const INBOX_FILTER_KEYS = Object.keys(INBOX_FILTERS) as InboxFilter[];

/** Anything the Selects don't offer is no filter. */
export function parseFilters(query: Record<string, string | string[] | undefined>): InboxFilters {
  const pick = (key: InboxFilter): string =>
    INBOX_FILTERS[key].options.find((o) => o.value === query[key])?.value ?? "all";
  return { stars: pick("stars"), days: pick("days"), replied: pick("replied") };
}

export function inboxHref(filters: InboxFilters, before?: string): string {
  const q = new URLSearchParams(
    INBOX_FILTER_KEYS.flatMap((key) => (filters[key] === "all" ? [] : [[key, filters[key]]])),
  );
  if (before) q.set("before", before);
  return q.size > 0 ? `${INBOX_PATH}?${q.toString()}` : INBOX_PATH;
}

/** "Last 7 days" is today and the six UK days before it, as on Overview. */
export function filterQuery(
  { stars, days, replied }: InboxFilters,
  now: Date,
): Pick<InboxQuery, "stars" | "since" | "replied"> {
  const since = days === "all" ? undefined : londonDays(now, Number(days))[0]?.start;
  return {
    ...(stars !== "all" ? { stars: Number(stars) } : {}),
    ...(since ? { since } : {}),
    ...(replied !== "all" ? { replied: replied === "yes" } : {}),
  };
}

export const customerLabel = (row: Pick<InboxRow, "customerName">): string =>
  row.customerName ?? "Former member";

/** `country`: the shop's, whose calendar the date is on (none: the UK). */
export function visitText({ receipt, lastVisitAt }: InboxRow, country?: string): string {
  if (receipt)
    return `Receipt ${receipt.number.toLocaleString("en-GB")}, ${formatDate(receipt.at, country)}`;
  return lastVisitAt ? `Last visit ${formatDate(lastVisitAt, country)}` : "No visits yet";
}
