import "server-only";
import { londonDay } from "@/lib/format-date";
import { env } from "@/server/env";
import {
  type Allowance,
  type CountedPlace,
  takeCountedPlace,
  takeCountedPlaces,
} from "@/server/security/counted-places";
import { secondsToLondonMidnight } from "./listing-limits";

/**
 * P4-04 limits (plan D10; SECURITY §6 rows, step G): reports 10 an hour and 30 a UK day per user, appeals 3 a UK day
 * per user, all failing closed (no counter, no report: 503 + Retry-After). Fixed windows that give a place back, so a
 * repeat report (same answer, nothing new) and a refused one don't count. The moderators' own 120 a minute is the
 * action's burst limit (fails open, every decision is audited).
 */
export const MODERATION_LIMITS = {
  reportsPerHour: 10,
  reportsPerDay: 30,
  appealsPerDay: 3,
  decisionsPerMinute: 120,
} as const;

export const MODERATION_LIMIT_MESSAGES = {
  reports: "You've sent a lot of reports. Please try again later.",
  appeals: "You can send 3 appeals a day. Please try again tomorrow.",
} as const;

const HOUR_SEC = 3_600;
const DAY_KEY_TTL_SEC = 48 * HOUR_SEC;

const key = (name: string, window: string, userId: string): string =>
  `${env().REDIS_KEY_PREFIX}${name}:${window}:${userId}`;

/** The UTC hour a request falls in ("2026-12-11T21"); the hour key lives 2 hours. */
const utcHour = (now: Date): string => now.toISOString().slice(0, 13);
const secondsToNextHour = (now: Date): number =>
  Math.max(1, HOUR_SEC - Math.floor((now.getTime() % (HOUR_SEC * 1000)) / 1000));

/** One report's place in this hour's and this UK day's allowance. */
export function takeReportPlace(userId: string, now: Date = new Date()): Promise<CountedPlace> {
  const hour: Allowance = {
    key: key("reports-hour", utcHour(now), userId),
    max: MODERATION_LIMITS.reportsPerHour,
    ttlSec: 2 * HOUR_SEC,
    message: MODERATION_LIMIT_MESSAGES.reports,
    retryAfterSec: secondsToNextHour(now),
    name: "reports-hour",
  };
  const day: Allowance = {
    key: key("reports-day", londonDay(now), userId),
    max: MODERATION_LIMITS.reportsPerDay,
    ttlSec: DAY_KEY_TTL_SEC,
    message: MODERATION_LIMIT_MESSAGES.reports,
    retryAfterSec: secondsToLondonMidnight(now),
    name: "reports-day",
  };
  return takeCountedPlaces([hour, day]);
}

/** One appeal's place in this UK day's allowance. */
export function takeAppealPlace(userId: string, now: Date = new Date()): Promise<CountedPlace> {
  return takeCountedPlace({
    key: key("appeals-day", londonDay(now), userId),
    max: MODERATION_LIMITS.appealsPerDay,
    ttlSec: DAY_KEY_TTL_SEC,
    message: MODERATION_LIMIT_MESSAGES.appeals,
    retryAfterSec: secondsToLondonMidnight(now),
    name: "appeals-day",
  });
}
