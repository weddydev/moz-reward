import "server-only";
import { londonDay } from "@/lib/format-date";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { limiterRedis } from "@/server/security/rate-limit";

/**
 * Review help's drafts per customer per UK day (P3-02b, security design check HIGH-1; SECURITY §6 "5 / day / user").
 * One script counts and refuses, so parallel requests can't pass the limit. Counted per London day, kept 48 hours.
 * Fails closed: no counter, no draft. The draft is written on our server, so there is no money to cap and no
 * concurrency slot to hold (DECISIONS 5 Dec "P3-02b").
 */
const DAY_KEY_TTL_SEC = 48 * 60 * 60;

// KEYS: this customer's count today. ARGV: ttl. Returns the count including this request.
const TAKE = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

export const REVIEW_HELP_OFF = "Review help is off right now. You can type your own.";

export const reviewHelpUsedUp = (perUser: number): string =>
  `You've used review help ${String(perUser)} ${perUser === 1 ? "time" : "times"} today. You can type your own.`;

const dayKey = (userId: string, day: string): string =>
  `${env().REDIS_KEY_PREFIX}review-help:${day}:${userId}`;

/** Counts one draft for this customer today, or refuses it with an `AppError` before anything is written. */
export async function takeDailyDraft(
  userId: string,
  perUser: number,
  now: Date = new Date(),
): Promise<void> {
  let count: number;
  try {
    count = Number(
      await limiterRedis().eval(TAKE, 1, dayKey(userId, londonDay(now)), DAY_KEY_TTL_SEC),
    );
  } catch (err) {
    log().error({ err }, "Review help counter unavailable: draft refused");
    throw new AppError("UNAVAILABLE", REVIEW_HELP_OFF);
  }
  if (!Number.isSafeInteger(count) || count > perUser) {
    throw new AppError("RATE_LIMITED", reviewHelpUsedUp(perUser));
  }
}
