/** A receipt id as the database writes it (UUIDv7, lower case). */
const RECEIPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What the shop page's `?rate=` asks for (PRODUCT §7; P3 close review M2): `1` opens the review sheet without a
 * receipt (the landing's link, a refresh on it); a receipt id opens that receipt's sheet (a refresh on a sheet opened
 * from a receipt), only when it is one of the caller's own receipts listed on this page (`receiptIds`, read with the
 * caller's scope), so the address can't name someone else's. Anything else opens nothing. The send is checked again
 * on the server (`isOwnReceipt`). Nothing here depends on a rating (COMPLIANCE §1).
 */
export function rateFromQuery(
  value: string | string[] | undefined,
  receiptIds: readonly string[],
): { receiptId: string | null } | null {
  if (value === "1") return { receiptId: null };
  if (typeof value !== "string" || !RECEIPT_ID.test(value)) return null;
  return receiptIds.includes(value) ? { receiptId: value } : null;
}
