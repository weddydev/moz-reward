/**
 * When a saved offer's reminder goes out (P3-06, PRODUCT §8): 24 hours before a shop offer ends, or 17:00 UK time on
 * a Daily Drop's day. Pure: the job passes its clock in.
 */
import { londonDate, londonInstant } from "../time";
import type { OfferKind } from "./rules";

const DAY_MS = 86_400_000;

export type RemindableOffer = { kind: OfferKind; startsAt: Date; endsAt: Date };

export function reminderDueAt(offer: RemindableOffer): Date {
  if (offer.kind === "shop") return new Date(offer.endsAt.getTime() - DAY_MS);
  return new Date(londonInstant(Date.parse(`${londonDate(offer.startsAt)}T17:00:00Z`)));
}

/** Owed from the due time until the offer ends, and only when it was saved before the due time. */
export function reminderOwed(offer: RemindableOffer, savedAt: Date, now: Date): boolean {
  const due = reminderDueAt(offer).getTime();
  return savedAt.getTime() < due && due <= now.getTime() && now.getTime() < offer.endsAt.getTime();
}
