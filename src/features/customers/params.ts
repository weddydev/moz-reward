import {
  CUSTOMER_SEGMENTS,
  CUSTOMER_SORTS,
  type CustomerSegment,
  type CustomerSort,
} from "@/lib/customers";

/**
 * The Customers page's URL (P2-03): `?segment=` and `?sort=` are untrusted text, so anything unknown falls back to
 * the default. The search is never in the URL (a phone number would land in history and logs); it travels in the
 * directory action's POST body. `?export=` is the download route's refusal reason, turned into a message here.
 */
export const parseSegment = (raw: unknown): CustomerSegment =>
  (CUSTOMER_SEGMENTS as readonly unknown[]).includes(raw) ? (raw as CustomerSegment) : "all";

export const parseSort = (raw: unknown): CustomerSort =>
  (CUSTOMER_SORTS as readonly unknown[]).includes(raw) ? (raw as CustomerSort) : "recent";

export function customersHref(path: string, segment: CustomerSegment, sort: CustomerSort): string {
  const q = new URLSearchParams();
  if (segment !== "all") q.set("segment", segment);
  if (sort !== "recent") q.set("sort", sort);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

const EXPORT_REASONS = {
  expired: "That download link has expired or was already used. Ask for the file again.",
  unavailable: "That file is no longer available (files are kept for 24 hours). Ask for it again.",
  limited: "Too many downloads just now. Please wait a minute and try again.",
  denied: "Only the shop owner can download the customer list.",
} as const;

/** The message for `?export=<reason>`, or null for anything else. */
export function exportReasonMessage(raw: unknown): string | null {
  return typeof raw === "string" && Object.hasOwn(EXPORT_REASONS, raw)
    ? EXPORT_REASONS[raw as keyof typeof EXPORT_REASONS]
    : null;
}
