/**
 * UK time for business rules (ENGINEERING §8; ARCHITECTURE §4: every shop is in Europe/London). This is the one
 * module that names the zone (lint: no "Europe/London" elsewhere in src); callers pass the instant in, so tests
 * and the cache never read a hidden clock. Stored times stay UTC (timestamptz).
 */
export const LONDON_TZ = "Europe/London";
/**
 * DI-01: the demo countries' zones (this module stays the one that names zones). Visible shop times use them
 * (`shopWall` and friends, DI-03); background rules stay on UK time (T-31).
 */
export const COUNTRY_TIME_ZONES = {
  GB: LONDON_TZ,
  SA: "Asia/Riyadh",
  IN: "Asia/Kolkata",
  PK: "Asia/Karachi",
} as const;

/**
 * Longest ISO instant an input takes: ours are 24 characters (`toISOString`), nanoseconds with an offset are 35.
 * `z.iso.datetime()` alone allows a fraction of any length.
 */
export const ISO_INSTANT_MAX = 40;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const wallFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: LONDON_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateFormat = new Intl.DateTimeFormat("en-CA", { timeZone: LONDON_TZ });

/** The London wall clock at `ms`, as the UTC timestamp with the same digits (minute precision). */
export function londonWall(ms: number): number {
  const p: Record<string, number> = {};
  for (const part of wallFormat.formatToParts(new Date(ms))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0);
}

/**
 * The earliest instant whose London wall clock reads `wallMs`. In the missing spring hour, the first instant
 * after the gap (02:00 BST); in the repeated autumn hour, the first occurrence (BST).
 */
export function londonInstant(wallMs: number): number {
  for (let gap = 0; gap <= 60; gap++) {
    const wall = wallMs + gap * MINUTE;
    for (const offset of [60, 0]) {
      const utc = wall - offset * MINUTE;
      if (londonWall(utc) === wall) return utc;
    }
  }
  throw new Error("no London instant found within an hour"); // unreachable for Europe/London
}

/**
 * The latest instant whose London wall clock reads `wallMs`: in the repeated autumn hour the second occurrence
 * (GMT), so a span ending there covers both repeats (P3-09 happy hour); elsewhere the same as `londonInstant`.
 */
export function lastLondonInstant(wallMs: number): number {
  for (const offset of [0, 60]) {
    const utc = wallMs - offset * MINUTE;
    if (londonWall(utc) === wallMs) return utc;
  }
  return londonInstant(wallMs);
}

/** The London calendar date at `now` (YYYY-MM-DD). */
export const londonDate = (now: Date): string => dateFormat.format(now);

/**
 * DI-03: minutes ahead of UTC of the demo countries' zones. None of them changes its clocks, so one number each is
 * the whole rule (checked against `Intl` in the tests). The UK isn't here: it keeps the London functions above.
 */
const FIXED_OFFSET_MINUTES: Readonly<Record<string, number>> = { SA: 180, IN: 330, PK: 300 };

/**
 * A shop's own clock, for the times people see (DI-03; background rules stay on UK time, T-31). `country` is the
 * shop's country code; the UK, a missing or an unknown one is London, exactly as `londonWall` reads it.
 */
export function shopWall(ms: number, country: string | undefined): number {
  const offset = FIXED_OFFSET_MINUTES[country ?? "GB"];
  return offset === undefined ? londonWall(ms) : Math.floor(ms / MINUTE) * MINUTE + offset * MINUTE;
}

/** The instant the shop's wall clock reads `wallMs` (the UK's clock-change rules: `londonInstant`). */
export function shopInstant(wallMs: number, country: string | undefined): number {
  const offset = FIXED_OFFSET_MINUTES[country ?? "GB"];
  return offset === undefined ? londonInstant(wallMs) : wallMs - offset * MINUTE;
}

/** The shop's calendar date at `now` (YYYY-MM-DD). */
export const shopDate = (now: Date, country: string | undefined): string =>
  new Date(shopWall(now.getTime(), country)).toISOString().slice(0, 10);

/** The instant the shop's calendar day containing `now` began (DI-03: "Approved today"); the UK's: `londonDayStart`. */
export const shopDayStart = (now: Date, country: string | undefined): Date =>
  new Date(shopInstant(Date.parse(`${shopDate(now, country)}T00:00:00Z`), country));

/**
 * The instant the London day containing `now` began (00:00 UK time; P1-11 daily request cap). Across a clock
 * change the day is 23 or 25 hours long, so this is never `now` minus a fixed span.
 */
export const londonDayStart = (now: Date): Date =>
  new Date(londonInstant(Date.parse(`${londonDate(now)}T00:00:00Z`)));

/** The instant the London calendar month containing `now` began (00:00 UK time on the 1st; P2-03 "New this month"). */
export const londonMonthStart = (now: Date): Date =>
  new Date(londonInstant(Date.parse(`${londonDate(now).slice(0, 7)}-01T00:00:00Z`)));

/** A calendar date (YYYY-MM-DD) moved by whole days; no time zone involved. */
export function addDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new RangeError(`not a date: ${isoDate}`);
  return new Date(ms + days * DAY).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (YYYY-MM-DD; negative when `to` is earlier); no time zone involved. */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new RangeError(`not a date: ${from} / ${to}`);
  return Math.round((b - a) / DAY);
}

/** The Monday (YYYY-MM-DD) of the ISO week that contains `now` in London (streaks, PRODUCT §6). */
export function londonWeekStart(now: Date): string {
  const date = londonDate(now);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((weekday + 6) % 7));
}

function wholeCount(n: number, what: string): void {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a whole number`);
}

/** Moves `at` along the London wall clock (offsets are whole hours, so seconds are carried as they are). */
function shiftWall(at: Date, move: (wall: Date) => number): Date {
  const ms = at.getTime();
  const subMinute = ((ms % MINUTE) + MINUTE) % MINUTE;
  return new Date(londonInstant(move(new Date(londonWall(ms)))) + subMinute);
}

/**
 * `at` plus whole calendar months in London, same wall time; a day the target month lacks becomes its last
 * day (31 Jan + 1 → 28/29 Feb). A wall time in the missing spring hour moves to 02:00 BST (`londonInstant`).
 */
export function addLondonMonths(at: Date, months: number): Date {
  wholeCount(months, "months");
  return shiftWall(at, (w) => {
    const target = w.getUTCMonth() + months;
    const lastDay = new Date(Date.UTC(w.getUTCFullYear(), target + 1, 0)).getUTCDate();
    return Date.UTC(
      w.getUTCFullYear(),
      target,
      Math.min(w.getUTCDate(), lastDay),
      w.getUTCHours(),
      w.getUTCMinutes(),
    );
  });
}

/** `at` plus whole calendar days in London, same wall time (a day across a clock change is 23 or 25 h). */
export function addLondonDays(at: Date, days: number): Date {
  wholeCount(days, "days");
  return shiftWall(at, (w) => w.getTime() + days * DAY);
}
