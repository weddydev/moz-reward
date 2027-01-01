import type { BadgeTone } from "@/components/ui/Badge";
import type { MemberId } from "@/lib/brand";
import { formatMemberId } from "@/lib/code-format";

/** Client-safe labels for the admin Customers pages (P2-13, PRODUCT §16; plan docs/phases/P2-13-plan.md §2, §8). */

/** The longest search the box sends: a full email address (254); names stop at 80 (`customerSearchKind`). */
export const CUSTOMER_SEARCH_MAX = 254;

/** One "Show" filter at a time (DECISIONS 4 Dec, P2-13 step G). "" = every account the search matches. */
export const CUSTOMER_FILTERS = [
  "blocked",
  "erased",
  "inactive",
  "openRequest",
  "openRecovery",
] as const;
export type CustomerFilter = (typeof CUSTOMER_FILTERS)[number];

export const CUSTOMER_FILTER_LABELS: Readonly<Record<CustomerFilter, string>> = {
  blocked: "Blocked",
  erased: "Erased",
  inactive: "Inactive for 24 months",
  openRequest: "Open data request",
  openRecovery: "Recovery in progress",
};

/**
 * The name an admin sees: a customer who signed in but hasn't joined a shop yet has no profile and may have no
 * name at all. Display only: the search pages by the stored name.
 */
export const NO_NAME = "No name yet";
export const displayName = (name: string): string => name.trim() || NO_NAME;

/** A stored member ID as the shop's screens and the customer's own card show it ("A3W-ZBV"). */
export const memberIdText = (memberId: string): string => formatMemberId(memberId as MemberId);

/** The filter object the search action takes, from the one chosen. */
export function filtersOf(filter: CustomerFilter | ""): Partial<Record<CustomerFilter, true>> {
  return filter ? { [filter]: true } : {};
}

export type CustomerStateKey = "active" | "blocked" | "erased" | "erasurePending";

export const CUSTOMER_STATE: Readonly<
  Record<CustomerStateKey, { label: string; tone: BadgeTone }>
> = {
  active: { label: "Active", tone: "open" },
  blocked: { label: "Blocked", tone: "warning" },
  erasurePending: { label: "Erasure pending", tone: "warning" },
  erased: { label: "Erased", tone: "closed" },
};

/** The state a customer shows: erased wins, then blocked, then an open deletion request. */
export function customerStateKey(s: {
  erased: boolean;
  blocked: boolean;
  erasurePending?: boolean;
}): CustomerStateKey {
  if (s.erased) return "erased";
  if (s.blocked) return "blocked";
  if (s.erasurePending) return "erasurePending";
  return "active";
}

export const DATA_REQUEST_KIND: Readonly<Record<"export" | "deletion", string>> = {
  export: "Data export",
  deletion: "Deletion",
};

export const DATA_REQUEST_SOURCE: Readonly<Record<"admin" | "self" | "retention", string>> = {
  admin: "Admin",
  self: "Customer",
  retention: "Retention review",
};

export const DATA_REQUEST_STATUS: Readonly<
  Record<
    "pending" | "ready" | "completed" | "failed" | "cancelled",
    { label: string; tone: BadgeTone }
  >
> = {
  pending: { label: "Pending", tone: "warning" },
  ready: { label: "Ready to download", tone: "open" },
  completed: { label: "Completed", tone: "neutral" },
  failed: { label: "Failed", tone: "closed" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export const RECOVERY_STATUS: Readonly<
  Record<
    "open" | "approved" | "cancelled" | "completed" | "failed",
    { label: string; tone: BadgeTone }
  >
> = {
  open: { label: "Waiting for approval", tone: "warning" },
  approved: { label: "Approved, on hold", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  completed: { label: "Completed", tone: "open" },
  failed: { label: "Failed", tone: "closed" },
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "February", or "—" when not given (the year is never stored). */
export const birthdayMonthText = (month: number | null): string =>
  (month === null ? undefined : MONTHS[month - 1]) ?? "—";
