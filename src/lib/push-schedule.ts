import { formatTime } from "./format-date";
import { addDays, shopDate, shopInstant, shopWall } from "./time";

/**
 * When a push may go and how long a push service may hold it (P3-07; PRODUCT §9, COMPLIANCE §3; security design
 * MUSTs 3 and 11). Pure: the dispatcher passes its clock in, so tests pin the boundaries and both DST days.
 *
 * - Quiet hours are 21:00–08:00 on the shop's own clock (`country`; UK shops and a missing country: Europe/London):
 *   marketing push waits until 08:00 there (transactional push never waits). DECISIONS 23 Dec "quiet hours run on the
 *   shop's clock".
 * - TTL (the push service's hold time; the library's default is 4 weeks): transactional 24 h; marketing at most until
 *   the next 21:00 and the content's end, so a phone that comes back online at night never shows it late.
 */
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;
export const TRANSACTIONAL_TTL_S = 24 * 3_600;

const hourOf = (now: Date, country: string | undefined): number =>
  new Date(shopWall(now.getTime(), country)).getUTCHours();
const atShop = (isoDate: string, hour: number, country: string | undefined): Date =>
  new Date(shopInstant(Date.parse(`${isoDate}T${String(hour).padStart(2, "0")}:00:00Z`), country));

/** True from 21:00:00 to 07:59:59 on the shop's clock. */
export function inQuietHours(now: Date, country?: string): boolean {
  const hour = hourOf(now, country);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

/** The shop's 08:00 that ends the quiet hours `now` falls in (or the next one, outside them). */
export function quietHoursEnd(now: Date, country?: string): Date {
  const today = shopDate(now, country);
  return atShop(
    hourOf(now, country) >= QUIET_END_HOUR ? addDays(today, 1) : today,
    QUIET_END_HOUR,
    country,
  );
}

/** The shop's next 21:00 after `now` (today's, before 21:00). */
export function nextQuietStart(now: Date, country?: string): Date {
  const today = shopDate(now, country);
  return atShop(
    hourOf(now, country) >= QUIET_START_HOUR ? addDays(today, 1) : today,
    QUIET_START_HOUR,
    country,
  );
}

/** When phones ring for a marketing push sent at `at`: "08:00" on the shop's clock in quiet hours, else null (at once). */
export const phonesRingAt = (at: Date, country?: string): string | null =>
  inQuietHours(at, country) ? formatTime(quietHoursEnd(at, country), country) : null;

/**
 * The push's TTL in whole seconds; 0 or less means "don't send" (marketing in quiet hours, or its content has ended).
 */
export function pushTtlSeconds(input: {
  kind: "transactional" | "marketing";
  now: Date;
  /** Marketing: when its content (the offer) ends; null when it has none. */
  contentEndsAt: Date | null;
  /** The shop's country: marketing's quiet hours are on its clock. */
  country?: string | undefined;
}): number {
  if (input.kind === "transactional") return TRANSACTIONAL_TTL_S;
  if (inQuietHours(input.now, input.country)) return 0;
  const until = Math.min(
    nextQuietStart(input.now, input.country).getTime(),
    input.contentEndsAt?.getTime() ?? Number.POSITIVE_INFINITY,
  );
  return Math.min(TRANSACTIONAL_TTL_S, Math.floor((until - input.now.getTime()) / 1000));
}
