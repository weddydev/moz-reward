import "server-only";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { limiterRedis, UNAVAILABLE_RETRY_SEC } from "./rate-limit";

/**
 * A fixed-window allowance that can give a place back (P4-01's listings a day, P4-04's reports and appeals): one
 * script counts and refuses, so parallel requests can't pass the limit, and a request that then doesn't happen (a
 * refusal further on, a repeat report) returns its place. Fails closed: no counter, no request (503 + Retry-After).
 * Keys live on the limiter Redis and outlast their window (a London day key 48 h, so a 25-hour DST day is covered).
 */

// KEYS: the window's key. ARGV: ttl, max. Returns the count including this request. Every place taken starts the expiry
// again, so the counter outlives each of them (P5-14; a day's or hour's key names its window, so it only stays a little
// longer); a refusal doesn't, so asking again can't keep a lost place alive.
const TAKE = `
local n = redis.call('INCR', KEYS[1])
if n <= tonumber(ARGV[2]) then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

// KEYS: the same key. Gives one place back, never below zero.
const GIVE_BACK = `
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n > 0 then return redis.call('DECR', KEYS[1]) end
return 0
`;

/** A place taken from an allowance: `giveBack` returns it when the request doesn't happen. */
export type CountedPlace = { giveBack: () => Promise<void> };

export type Allowance = {
  /** Full Redis key (prefix included) of this window for this user. */
  key: string;
  max: number;
  ttlSec: number;
  /** The refusal's words and when to try again. */
  message: string;
  retryAfterSec: number;
  /** Names the counter in logs (never the key: it holds a user id). */
  name: string;
};

export async function takeCountedPlace(a: Allowance): Promise<CountedPlace> {
  let count: number;
  try {
    count = Number(await limiterRedis().eval(TAKE, 1, a.key, a.ttlSec, a.max));
  } catch (err) {
    log().error({ err, counter: a.name }, "allowance counter unavailable: request refused");
    throw new AppError("UNAVAILABLE", undefined, undefined, {
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  }
  const giveBack = async (): Promise<void> => {
    try {
      await limiterRedis().eval(GIVE_BACK, 1, a.key);
    } catch (err) {
      log().warn({ err, counter: a.name }, "allowance refund failed");
    }
  };
  if (!Number.isSafeInteger(count) || count > a.max) {
    await giveBack();
    throw new AppError("RATE_LIMITED", a.message, undefined, { retryAfterSec: a.retryAfterSec });
  }
  return { giveBack };
}

/** Several allowances at once (an hour and a day): all or none; a refusal gives back the places already taken. */
export async function takeCountedPlaces(all: readonly Allowance[]): Promise<CountedPlace> {
  const taken: CountedPlace[] = [];
  try {
    for (const a of all) taken.push(await takeCountedPlace(a));
  } catch (err) {
    await Promise.all(taken.map((t) => t.giveBack()));
    throw err;
  }
  return {
    giveBack: async () => {
      await Promise.all(taken.map((t) => t.giveBack()));
    },
  };
}
