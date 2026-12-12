import "server-only";
import { londonDay } from "@/lib/format-date";
import { LISTINGS_PER_DAY } from "@/lib/marketplace/listing-fields";
import { addLondonDays, londonDayStart } from "@/lib/time";
import { env } from "@/server/env";
import { type CountedPlace, takeCountedPlace } from "@/server/security/counted-places";

/**
 * New listings per customer per UK day (P4-01 plan §4, §9 SHOULD; SECURITY §6 "10 / day"). One script counts and
 * refuses, so parallel creates can't pass the limit; a create the database then refuses (3 active, 18+, a photo)
 * gives its place back. Counted per London day (DST-safe: the key is the London date), kept 48 hours. Fails closed:
 * no counter, no listing (503 + Retry-After). The database counts again from `created_at` under the seller's lock
 * (`listing_admit`), so a lost refund or a flushed Redis never lets an 11th through.
 */
const DAY_KEY_TTL_SEC = 48 * 60 * 60;

export const DAILY_LISTINGS_USED_UP = `You can post ${String(LISTINGS_PER_DAY)} listings a day. Please try again tomorrow.`;

const dayKey = (userId: string, day: string): string =>
  `${env().REDIS_KEY_PREFIX}listings-day:${day}:${userId}`;

/** A place taken from today's allowance: `giveBack` returns it when the create doesn't happen. */
export type DailyListingSlot = CountedPlace;

/** Seconds until the next London midnight (at least 1). */
export const secondsToLondonMidnight = (now: Date): number =>
  Math.max(1, Math.ceil((addLondonDays(londonDayStart(now), 1).getTime() - now.getTime()) / 1000));

/** Takes one of today's listing places for this customer, or refuses with an `AppError` before anything is written. */
export function takeDailyListing(
  userId: string,
  now: Date = new Date(),
): Promise<DailyListingSlot> {
  return takeCountedPlace({
    key: dayKey(userId, londonDay(now)),
    max: LISTINGS_PER_DAY,
    ttlSec: DAY_KEY_TTL_SEC,
    message: DAILY_LISTINGS_USED_UP,
    retryAfterSec: secondsToLondonMidnight(now),
    name: "listings-day",
  });
}
