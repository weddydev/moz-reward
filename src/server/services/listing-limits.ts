import "server-only";
import { londonDay } from "@/lib/format-date";
import { LISTINGS_PER_DAY } from "@/lib/marketplace/listing-fields";
import { addLondonDays, londonDayStart } from "@/lib/time";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { limiterRedis, UNAVAILABLE_RETRY_SEC } from "@/server/security/rate-limit";

/**
 * New listings per customer per UK day (P4-01 plan §4, §9 SHOULD; SECURITY §6 "10 / day"). One script counts and
 * refuses, so parallel creates can't pass the limit; a create the database then refuses (3 active, 18+, a photo)
 * gives its place back. Counted per London day (DST-safe: the key is the London date), kept 48 hours. Fails closed:
 * no counter, no listing (503 + Retry-After). The database counts again from `created_at` under the seller's lock
 * (`listing_admit`), so a lost refund or a flushed Redis never lets an 11th through.
 */
const DAY_KEY_TTL_SEC = 48 * 60 * 60;

// KEYS: this seller's count today. ARGV: ttl. Returns the count including this request.
const TAKE = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

// KEYS: the same key. Gives one place back, never below zero.
const GIVE_BACK = `
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n > 0 then return redis.call('DECR', KEYS[1]) end
return 0
`;

export const DAILY_LISTINGS_USED_UP = `You can post ${String(LISTINGS_PER_DAY)} listings a day. Please try again tomorrow.`;

const dayKey = (userId: string, day: string): string =>
  `${env().REDIS_KEY_PREFIX}listings-day:${day}:${userId}`;

/** A place taken from today's allowance: `giveBack` returns it when the create doesn't happen. */
export type DailyListingSlot = { giveBack: () => Promise<void> };

/** Seconds until the next London midnight (at least 1). */
export const secondsToLondonMidnight = (now: Date): number =>
  Math.max(1, Math.ceil((addLondonDays(londonDayStart(now), 1).getTime() - now.getTime()) / 1000));

/** Takes one of today's listing places for this customer, or refuses with an `AppError` before anything is written. */
export async function takeDailyListing(
  userId: string,
  now: Date = new Date(),
): Promise<DailyListingSlot> {
  const key = dayKey(userId, londonDay(now));
  let count: number;
  try {
    count = Number(await limiterRedis().eval(TAKE, 1, key, DAY_KEY_TTL_SEC));
  } catch (err) {
    log().error({ err }, "listing day counter unavailable: create refused");
    throw new AppError("UNAVAILABLE", undefined, undefined, {
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  }
  const giveBack = async (): Promise<void> => {
    try {
      await limiterRedis().eval(GIVE_BACK, 1, key);
    } catch (err) {
      // The database still counts today's rows, so a lost refund only costs this seller one place today.
      log().warn({ err }, "listing day counter refund failed");
    }
  };
  if (!Number.isSafeInteger(count) || count > LISTINGS_PER_DAY) {
    await giveBack();
    throw new AppError("RATE_LIMITED", DAILY_LISTINGS_USED_UP, undefined, {
      retryAfterSec: secondsToLondonMidnight(now),
    });
  }
  return { giveBack };
}
