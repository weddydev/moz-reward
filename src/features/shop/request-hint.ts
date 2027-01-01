/**
 * The customer layout's realtime stream raises this window event when a shop rejects one of the customer's requests
 * (PRODUCT §5), so that shop's open page can say so. Its own tiny module, so the layout doesn't load the request flow.
 */
export const REQUEST_REJECTED_EVENT = "moz:request-rejected";
export type RequestRejected = { shopId: string };

/** The shop of a rejected request, from a `request_decided` event's data; null for every other outcome. */
export function rejectedBy(data: unknown): RequestRejected | null {
  if (typeof data !== "object" || data === null) return null;
  const { outcome, shopId } = data as { outcome?: unknown; shopId?: unknown };
  return outcome === "rejected" && typeof shopId === "string" ? { shopId } : null;
}
