import { addDays, londonDate, londonInstant, londonWall } from "./time";

/**
 * When a push may go and how long a push service may hold it (P3-07; PRODUCT §9, COMPLIANCE §3; security design
 * MUSTs 3 and 11). Pure: the dispatcher passes its clock in, so tests pin the boundaries and both DST days.
 *
 * - Quiet hours are 21:00–08:00 UK time: marketing push waits until 08:00 (transactional push never waits).
 * - TTL (the push service's hold time; the library's default is 4 weeks): transactional 24 h; marketing at most until
 *   the next 21:00 and the content's end, so a phone that comes back online at night never shows it late.
 */
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;
export const TRANSACTIONAL_TTL_S = 24 * 3_600;

const hourOf = (now: Date): number => new Date(londonWall(now.getTime())).getUTCHours();
const atLondon = (isoDate: string, hour: number): Date =>
  new Date(londonInstant(Date.parse(`${isoDate}T${String(hour).padStart(2, "0")}:00:00Z`)));

/** True from 21:00:00 to 07:59:59 UK time. */
export function inQuietHours(now: Date): boolean {
  const hour = hourOf(now);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

/** The 08:00 UK time that ends the quiet hours `now` falls in (or the next one, outside them). */
export function quietHoursEnd(now: Date): Date {
  const today = londonDate(now);
  return atLondon(hourOf(now) >= QUIET_END_HOUR ? addDays(today, 1) : today, QUIET_END_HOUR);
}

/** The next 21:00 UK time after `now` (today's, before 21:00). */
export function nextQuietStart(now: Date): Date {
  const today = londonDate(now);
  return atLondon(hourOf(now) < QUIET_START_HOUR ? today : addDays(today, 1), QUIET_START_HOUR);
}

/**
 * The push's TTL in whole seconds; 0 or less means "don't send" (marketing in quiet hours, or its content has ended).
 */
export function pushTtlSeconds(input: {
  kind: "transactional" | "marketing";
  now: Date;
  /** Marketing: when its content (the offer) ends; null when it has none. */
  contentEndsAt: Date | null;
}): number {
  if (input.kind === "transactional") return TRANSACTIONAL_TTL_S;
  if (inQuietHours(input.now)) return 0;
  const until = Math.min(
    nextQuietStart(input.now).getTime(),
    input.contentEndsAt?.getTime() ?? Number.POSITIVE_INFINITY,
  );
  return Math.min(TRANSACTIONAL_TTL_S, Math.floor((until - input.now.getTime()) / 1000));
}
