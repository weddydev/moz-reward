import { formatMemberId } from "@/lib/code-format";
import type { CustomerSegment, CustomerSort } from "@/lib/customers";
import { formatDate } from "@/lib/format-date";
import { initialsOf } from "@/lib/initials";
import { ingotPercent } from "@/lib/loyalty/ingot";
import { currencyOf, formatMoney } from "@/lib/money";
import { shopDate } from "@/lib/time";
import type { CustomerRow } from "@/server/repos/customers";

/**
 * What the Customers page and the customer profile show for a member (P2-03, PRODUCT §14, DESIGN §15 screen 16).
 * Pure, so the copy and the rules (erased = "Former member" with no PII, left = "Left" with progress frozen) are
 * unit-tested without a browser. Star rating is never a column, segment or sort (PRODUCT §14).
 */

export const SEGMENT_LABELS: Readonly<Record<CustomerSegment, string>> = {
  all: "All members",
  lapsed: "Lapsed 30 days",
  close: "Close to reward",
  top: "Top 10%",
  new: "New this month",
};

export const SORT_LABELS: Readonly<Record<CustomerSort, string>> = {
  recent: "Last visit",
  joined: "Joined",
  visits: "Visits",
};

const EMPTY: Readonly<Record<CustomerSegment, { title: string; message: string }>> = {
  all: {
    title: "No members yet",
    message: "Customers who join with your QR code show here, newest visits first.",
  },
  lapsed: {
    title: "Nobody has lapsed",
    message: "Members with no visit for 30 days or more show here.",
  },
  close: {
    title: "Nobody is close yet",
    message: "Members at 75% or more of their next reward show here.",
  },
  top: {
    title: "No spend in the last 90 days",
    message: "Your top 10% of members by spend over the last 90 days show here.",
  },
  new: {
    title: "No new members this month",
    message: "Members who joined since the 1st of this month show here.",
  },
};

export const segmentEmpty = (segment: CustomerSegment): { title: string; message: string } =>
  EMPTY[segment];

const count = new Intl.NumberFormat("en-GB");
const DAY_MS = 86_400_000;

/** "Today", "Yesterday", "5 days ago", by the shop's calendar day (the UK's without a `country`; so a visit at 23:59 last night is Yesterday). */
export function daysAgoLabel(at: Date, now: Date, country?: string): string {
  const days = Math.round(
    (Date.parse(`${shopDate(now, country)}T00:00:00Z`) -
      Date.parse(`${shopDate(at, country)}T00:00:00Z`)) /
      DAY_MS,
  );
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${count.format(days)} days ago`;
}

const TIERS: Readonly<Record<CustomerRow["tier"], string>> = {
  bronze: "Bronze",
  silver: "Silver",
  gold: "Gold",
};

export type CustomerStatus = "active" | "left" | "erased";

export type CustomerView = {
  id: string;
  name: string;
  initials: string;
  /** "K7Q-42M"; null for a former member. */
  memberId: string | null;
  status: CustomerStatus;
  statusLabel: string | null;
  joined: string;
  visits: string;
  lastVisit: string;
  lastVisitAgo: string | null;
  spend: string;
  averageSpend: string;
  progressPercent: number;
  progressLabel: string;
  tier: string;
};

export function customerView(row: CustomerRow, now: Date, country?: string): CustomerView {
  const status: CustomerStatus = row.erased ? "erased" : row.leftAt ? "left" : "active";
  const name = row.erased ? "Former member" : (row.name ?? "Member");
  const size = row.ingotSize;
  const currency = currencyOf(country);
  // Visits without an amount say nothing about spend: "—", never £0.00 (which means every amount was reversed).
  const unknownSpend = row.visits > 0 && row.hasAmounts === false;
  return {
    id: row.membershipId,
    name,
    initials: row.erased ? "" : initialsOf(name),
    memberId: row.erased || !row.memberId ? null : formatMemberId(row.memberId),
    status,
    statusLabel: status === "erased" ? "Former member" : status === "left" ? "Left" : null,
    joined: formatDate(row.joinedAt, country),
    visits: count.format(row.visits),
    lastVisit: row.lastVisitAt ? formatDate(row.lastVisitAt, country) : "No visits yet",
    lastVisitAgo: row.lastVisitAt ? daysAgoLabel(row.lastVisitAt, now, country) : null,
    spend: unknownSpend ? "—" : formatMoney(row.totalSpendPence, currency),
    averageSpend:
      row.visits > 0 && (row.totalSpendPence > 0 || row.hasAmounts === true)
        ? formatMoney(Math.round(row.totalSpendPence / row.visits), currency)
        : "—",
    progressPercent: size ? ingotPercent(row.progressGold, size) : 0,
    progressLabel: size
      ? `${count.format(row.progressGold)} / ${count.format(size)} gold`
      : "No programme yet",
    tier: TIERS[row.tier],
  };
}
