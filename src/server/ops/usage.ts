import "server-only";
import { londonDay } from "@/lib/format-date";
import { addLondonDays, londonDayStart } from "@/lib/time";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { limiterRedis } from "@/server/security/rate-limit";
import type { Redis } from "ioredis";

/**
 * Free-tier usage counters (P0-13, ARCHITECTURE §10: "every quota has an alert at 70%"). Kept in redis-queue
 * (never evicted), bumped fire-and-forget: a counter that fails to count must never fail the send.
 *  - email: messages handed to a provider today (UK day; the providers' daily caps), and Resend's own of them (a day
 *    and a month: password links go through Resend only, P5-14).
 *  - sentry: error events we sent this calendar month (an approximation of Sentry's billing month; Sentry may
 *    still drop some, so this errs high — the safe side for a quota alert).
 */
const DAY_TTL_SEC = 3 * 24 * 60 * 60;
const MONTH_TTL_SEC = 40 * 24 * 60 * 60;

const emailKey = (day: string): string => `${env().REDIS_KEY_PREFIX}usage:email:${day}`;
/** P5-14: today's mails through Resend (its free plan is 100 a day). */
const resendKey = (day: string): string => `${env().REDIS_KEY_PREFIX}usage:email-resend:${day}`;
/** P2-11: the weekly owner email's own count today (its ≤ 150/day pace, ARCHITECTURE §10). */
const weeklyEmailKey = (day: string): string =>
  `${env().REDIS_KEY_PREFIX}usage:email-weekly:${day}`;
/** P2-16 (F1): `/join` confirmation mails taken today; the key dies at the next 00:00 UK. */
export const applicationMailKey = (day: string): string =>
  `${env().REDIS_KEY_PREFIX}usage:email-application:${day}`;
const onceKey = (name: string, day: string): string =>
  `${env().REDIS_KEY_PREFIX}usage:once:${name}:${day}`;
/** P5-12: Resend's mails per UK calendar month (its free plan is 3,000 a month). */
const emailMonthKey = (month: string): string =>
  `${env().REDIS_KEY_PREFIX}usage:email-month:${month}`;
const sentryKey = (month: string): string => `${env().REDIS_KEY_PREFIX}usage:sentry:${month}`;
const monthOf = (date: Date): string => londonDay(date).slice(0, 7);

function bump(key: string, ttlSec: number, redis: Redis): void {
  void redis
    .multi()
    .incr(key)
    .expire(key, ttlSec)
    .exec()
    .catch((err: unknown) => {
      log().warn({ err, counter: key.split(":").slice(-2, -1)[0] }, "usage counter not updated");
    });
}

export function countEmailSent(via: string, now = new Date(), redis: Redis = limiterRedis()): void {
  bump(emailKey(londonDay(now)), DAY_TTL_SEC, redis);
  if (via !== "resend") return;
  bump(resendKey(londonDay(now)), DAY_TTL_SEC, redis);
  bump(emailMonthKey(monthOf(now)), MONTH_TTL_SEC, redis);
}

/** P2-11: one weekly owner email sent today (on top of `countEmailSent`). */
export function countWeeklyEmailSent(now = new Date(), redis: Redis = limiterRedis()): void {
  bump(weeklyEmailKey(londonDay(now)), DAY_TTL_SEC, redis);
}

/**
 * P2-11: today's counts (UK day) for the budget decision. Throws when Redis can't answer; the sender then
 * fails open (a counter outage never blocks mail: the providers' own caps are the backstop).
 */
export async function readEmailCounts(
  now = new Date(),
  redis: Redis = limiterRedis(),
): Promise<{ sentToday: number; weeklyToday: number; resendToday: number }> {
  const day = londonDay(now);
  const [sent, weekly, resend] = await redis.mget(
    emailKey(day),
    weeklyEmailKey(day),
    resendKey(day),
  );
  return {
    sentToday: Number(sent ?? 0),
    weeklyToday: Number(weekly ?? 0),
    resendToday: Number(resend ?? 0),
  };
}

export function countSentryEvent(now = new Date(), redis: Redis = limiterRedis()): void {
  bump(sentryKey(monthOf(now)), MONTH_TTL_SEC, redis);
}

export async function readUsage(
  now = new Date(),
  redis: Redis = limiterRedis(),
): Promise<{ emailToday: number; resendToday: number; emailMonth: number; sentryMonth: number }> {
  const [email, resend, emailMonth, sentry] = await redis.mget(
    emailKey(londonDay(now)),
    resendKey(londonDay(now)),
    emailMonthKey(monthOf(now)),
    sentryKey(monthOf(now)),
  );
  return {
    emailToday: Number(email ?? 0),
    resendToday: Number(resend ?? 0),
    emailMonth: Number(emailMonth ?? 0),
    sentryMonth: Number(sentry ?? 0),
  };
}

/** 00:00 Europe/London after `now`, in Unix seconds. */
const nextLondonMidnightSec = (now: Date): number =>
  Math.floor(addLondonDays(londonDayStart(now), 1).getTime() / 1000);

/**
 * P2-16 (F1): takes one of today's `/join` confirmation slots and returns how many are taken (this one included).
 * INCR + EXPIREAT the next 00:00 UK in one MULTI. Throws when redis-queue can't answer (the caller skips the mail).
 */
export async function takeApplicationMailSlot(
  now = new Date(),
  redis: Redis = limiterRedis(),
): Promise<number> {
  const key = applicationMailKey(londonDay(now));
  const replies = await redis.multi().incr(key).expireat(key, nextLondonMidnightSec(now)).exec();
  const [err, taken] = replies?.[0] ?? [new Error("no reply"), null];
  if (err || typeof taken !== "number") throw new Error("application mail counter unavailable");
  return taken;
}

/** True only the first time `name` is asked for on a UK day (SET NX until the next 00:00 UK). Throws if Redis is down. */
export async function firstTimeToday(
  name: string,
  now = new Date(),
  redis: Redis = limiterRedis(),
): Promise<boolean> {
  const ttl = Math.max(1, nextLondonMidnightSec(now) - Math.floor(now.getTime() / 1000));
  return (await redis.set(onceKey(name, londonDay(now)), "1", "EX", ttl, "NX")) === "OK";
}
