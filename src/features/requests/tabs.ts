/**
 * The Requests page's tabs and page cursor (P2-02, PRODUCT §14): Pending / Awaiting owner / Approved today /
 * Expired. Both arrive in the URL (`?tab=…&before=…`), so they are parsed as untrusted text: anything unknown
 * falls back to the first page of the Pending tab, never an error.
 */

export const REQUEST_TABS = ["pending", "awaiting", "approved", "expired"] as const;
export type RequestTab = (typeof REQUEST_TABS)[number];

export const TAB_LABELS: Readonly<Record<RequestTab, string>> = {
  pending: "Pending",
  awaiting: "Awaiting owner",
  approved: "Approved today",
  expired: "Expired",
};

/** Rows per page on every tab. */
export const REQUESTS_PAGE_SIZE = 25;

export function parseTab(value: string | string[] | undefined): RequestTab {
  const v = Array.isArray(value) ? value[0] : value;
  return (REQUEST_TABS as readonly string[]).includes(v ?? "") ? (v as RequestTab) : "pending";
}

// The page cursor moved to src/lib (P3-C close L4: src/server reads it too); the Requests pages keep this path.
export { decodeCursor, encodeCursor, type PageCursor } from "@/lib/page-cursor";
