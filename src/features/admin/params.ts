import { decodeCursor, encodeCursor, type PageCursor } from "@/features/requests/tabs";
import type { PlanType } from "@/lib/billing";

/**
 * URL parameters of the admin Applications and Plans & payments pages (P2-09). They arrive as untrusted text, so
 * each parses to a known value and anything else falls back to the first page of the default view, never an error.
 * Server-only in practice (the cursor uses Buffer); the client modules import `billing-view.ts` instead.
 */

export const APP_TABS = ["pending", "approved", "rejected"] as const;
export type AppTab = (typeof APP_TABS)[number];
export const APP_TAB_LABELS: Readonly<Record<AppTab, string>> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

const first = (v: string | string[] | undefined): string | undefined =>
  Array.isArray(v) ? v[0] : v;

export function parseAppTab(value: string | string[] | undefined): AppTab {
  const v = first(value) ?? "";
  return (APP_TABS as readonly string[]).includes(v) ? (v as AppTab) : "pending";
}

/** The keyset cursor (`created_at::text` + id, base64url), as the Requests page's. */
export const parseCursor = (value: string | string[] | undefined): PageCursor | null =>
  decodeCursor(value);
export const encodeAppCursor = (c: PageCursor): string => encodeCursor(c);

export function parsePlanFilter(value: string | string[] | undefined): PlanType | null {
  const v = first(value);
  return v === "monthly" || v === "lifetime" ? v : null;
}

/** Offset pages of 50; a page past 1000 (50,000 shops) is treated as a typo, not a request. */
const MAX_PLANS_PAGE = 1000;
export function parsePlansPage(value: string | string[] | undefined): number {
  const v = first(value) ?? "";
  if (!/^\d{1,4}$/.test(v)) return 0;
  const n = Number(v);
  return n <= MAX_PLANS_PAGE ? n : 0;
}
