/**
 * The customer's notification inbox (P3-07; DESIGN §15 screen 13, reference m13/d13; security design MUST 14). Shared
 * by the inbox page, the Wallet bell and the server; no zod (client).
 *
 * Filters are a fixed enum (the reference's chips: All, Offers, Rewards, Shops); anything else in the URL is All. Each
 * notice type sits in one chip's group (`INBOX_GROUP` in src/server/notifications/inbox.ts) or only under All.
 */
import { formatDate, formatTime } from "./format-date";
import { shopDate } from "./time";

export const INBOX_PATH = "/notifications";
export const INBOX_SETTINGS_PATH = "/notifications/settings";
export const INBOX_FILTERS = ["all", "offers", "rewards", "shops"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export type InboxGroup = Exclude<InboxFilter, "all">;
/** One inbox row as the page shows it (built on the server from the type's copy). */
export type InboxItem = {
  id: string;
  type: string;
  group: InboxGroup | null;
  shopName: string | null;
  /** The shop's country: the row's times are on its clock (none: the UK). */
  country?: string;
  title: string;
  body: string;
  /** Same-origin path the row opens (the inbox itself when the copy's path isn't). */
  path: string;
  createdAt: string;
  unread: boolean;
};

/**
 * Whether a row opens in the inbox's own detail on a phone instead of going to its page (P3-C close D1): a shop's
 * announcement (up to 300 characters, clamped to 2 lines in the list; the detail shows it whole with its Open button),
 * and a row with nowhere else to go. Desktop always opens rows in the panel.
 */
export const opensInInbox = (item: Pick<InboxItem, "type" | "path">): boolean =>
  item.type === "announcement" || item.path === INBOX_PATH;

export type UnreadCounts = Record<InboxFilter, number>;

/** Rows per page, and the most any query may ask for (MUST 14). */
export const INBOX_PAGE_SIZE = 20;
export const INBOX_PAGE_MAX = 50;

export const INBOX_FILTER_LABELS: Readonly<Record<InboxFilter, string>> = {
  all: "All",
  offers: "Offers",
  rewards: "Rewards",
  shops: "Shops",
};

export function parseInboxFilter(value: string | string[] | undefined): InboxFilter {
  const v = Array.isArray(value) ? value[0] : value;
  return v !== "all" && (INBOX_FILTERS as readonly string[]).includes(v ?? "")
    ? (v as InboxFilter)
    : "all";
}

export function inboxHref(q: { filter: InboxFilter; before?: string; id?: string }): string {
  const params = new URLSearchParams();
  if (q.filter !== "all") params.set("filter", q.filter);
  if (q.before) params.set("before", q.before);
  if (q.id) params.set("id", q.id);
  return params.size > 0 ? `${INBOX_PATH}?${params.toString()}` : INBOX_PATH;
}

/** C-87: the bell's badge text: none at 0, the number up to 99, then "99+". */
export function unreadBadge(n: number): string | null {
  if (!(n > 0)) return null;
  return n > 99 ? "99+" : String(Math.trunc(n));
}

/** C-87: the bell's accessible name ("Notifications, 2 new"); the badge itself is hidden from assistive tech. */
export function bellLabel(n: number): string {
  return n > 0 ? `Notifications, ${n.toLocaleString("en-GB")} new` : "Notifications";
}

/** Control characters (line breaks kept) and format characters such as bidi overrides (the emoji joiner kept). */
const UNSAFE = /(?![\n\u200D])[\p{Cc}\p{Cf}]/gu;

/**
 * A shop's reply as plain text for the inbox (security design LOW): no control or bidi characters, so a reply can't
 * reorder the text around it. React escapes the rest; it is never HTML.
 */
export function plainReplyText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(UNSAFE, "").trim();
}

export type InboxDayGroup = "Today" | "Yesterday" | "This week" | "Earlier";

/** Whole calendar days from `at` to `now` on the shop's clock, else the UK's (DST-safe: compares dates, not hours). */
function daysAgo(at: Date, now: Date, country?: string): number {
  const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
  return Math.round((utc(shopDate(now, country)) - utc(shopDate(at, country))) / 86_400_000);
}

/** The list's group headings (reference m13): today, yesterday, the rest of the last 7 days, then earlier. */
export function inboxDayGroup(at: Date, now: Date, country?: string): InboxDayGroup {
  const d = daysAgo(at, now, country);
  if (d <= 0) return "Today";
  if (d === 1) return "Yesterday";
  return d <= 6 ? "This week" : "Earlier";
}

/**
 * The rows under their headings, each row dated on its own shop's clock. Shops in two zones can disagree about which day
 * it is, so a row joins its heading wherever it stands in the list: a heading never shows twice.
 */
export function groupInboxRows<T extends Pick<InboxItem, "createdAt" | "country">>(
  items: readonly T[],
  now: Date,
): Array<[InboxDayGroup, T[]]> {
  const headings: readonly InboxDayGroup[] = ["Today", "Yesterday", "This week", "Earlier"];
  return headings.flatMap((heading): Array<[InboxDayGroup, T[]]> => {
    const rows = items.filter(
      (i) => inboxDayGroup(new Date(i.createdAt), now, i.country) === heading,
    );
    return rows.length > 0 ? [[heading, rows]] : [];
  });
}

const squash = (s: string): string => s.toLocaleLowerCase("en-GB").replace(/\s+/g, " ").trim();

/**
 * The row's shop line (P3-C close D6): the shop's name, unless the title or body already says it ("New offer at
 * Brew & Bloom" over "Brew & Bloom" read twice). Case and runs of spaces don't count as a difference.
 */
export function inboxShopLine(item: {
  title: string;
  body: string;
  shopName: string | null;
}): string | null {
  const name = squash(item.shopName ?? "");
  if (name === "") return null;
  return squash(item.title).includes(name) || squash(item.body).includes(name)
    ? null
    : (item.shopName?.trim() ?? null);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A row's time: `08:05` today or yesterday (under its heading), `Wed 18:18` this week, `27 Nov 2026` before. */
export function inboxTime(at: Date, now: Date, country?: string): string {
  const d = daysAgo(at, now, country);
  if (d <= 1) return formatTime(at, country);
  if (d <= 6) {
    const weekday = WEEKDAYS[new Date(`${shopDate(at, country)}T12:00:00Z`).getUTCDay()] ?? "";
    return `${weekday} ${formatTime(at, country)}`;
  }
  return formatDate(at, country);
}
