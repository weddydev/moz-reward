/**
 * Happy hour rules only the owner's form and the version history use (P3-09, IC-3), apart from `happy-hour.ts`, which
 * every card's badge loads: what is here stays out of the customer pages' initial JS.
 */
import { countryName } from "@/lib/countries";
import { shopWall } from "@/lib/time";
import {
  canonicalHappyHours,
  HAPPY_HOUR_LIMITS,
  minutesOf,
  NO_HAPPY_HOURS,
  sameHappyHours,
  WEEKDAYS,
  windowLabel,
  type HappyHourClock,
  type HappyHours,
  type HappyHourWindow,
  type Weekday,
} from "./happy-hour";

const LAST_MINUTE = 23 * 60 + 59;
const SUGGESTED = { start: 15 * 60, length: 2 * 60 } as const;
const hhmm = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** The free stretches of one day around its windows (end exclusive, so touching ends leave no gap). */
function freeGaps(onDay: readonly HappyHourWindow[]): { from: number; to: number }[] {
  const taken = onDay
    .map((w) => ({ from: minutesOf(w.start), to: minutesOf(w.end) }))
    .filter((t): t is { from: number; to: number } => t.from !== null && t.to !== null)
    .sort((a, b) => a.from - b.from);
  const gaps: { from: number; to: number }[] = [];
  let at = 0;
  for (const t of taken) {
    if (t.from > at) gaps.push({ from: at, to: t.from });
    at = Math.max(at, t.to);
  }
  if (LAST_MINUTE > at) gaps.push({ from: at, to: LAST_MINUTE });
  return gaps;
}

/**
 * The row "Add a window" adds (QA Q11: it must be valid as added): the first weekday without a window, else the
 * first with room for another; 15:00–17:00 at 2× when that is free (an afternoon lull is the common case), else
 * the first free 2 hours, else the longest free stretch. Null when no day can take another window.
 */
export function suggestNewWindow(windows: readonly HappyHourWindow[]): HappyHourWindow | null {
  const onDay = (d: Weekday): HappyHourWindow[] => windows.filter((w) => w.day === d);
  const days = [
    ...WEEKDAYS.filter((d) => onDay(d).length === 0),
    ...WEEKDAYS.filter((d) => onDay(d).length > 0 && onDay(d).length < HAPPY_HOUR_LIMITS.perDay),
  ];
  for (const day of days) {
    const gaps = freeGaps(onDay(day));
    const make = (from: number, to: number): HappyHourWindow => ({
      day,
      start: hhmm(from),
      end: hhmm(to),
      percent: 200,
    });
    const end = SUGGESTED.start + SUGGESTED.length;
    if (gaps.some((g) => g.from <= SUGGESTED.start && end <= g.to))
      return make(SUGGESTED.start, end);
    const roomy = gaps.find((g) => g.to - g.from >= SUGGESTED.length);
    if (roomy) return make(roomy.from, roomy.from + SUGGESTED.length);
    const longest = gaps.reduce<{ from: number; to: number } | null>(
      (best, g) => (best === null || g.to - g.from > best.to - best.from ? g : best),
      null,
    );
    if (longest) return make(longest.from, longest.to);
  }
  return null;
}

const DAY_MINUTES = 24 * 60;

/**
 * IC-3: London windows as the same hours on a shop's own clock, by the difference at `at` (London's summer time moves
 * it by an hour, the other clocks never change). The owner checks and saves them; nothing stored is rewritten. A window
 * past the shop's midnight becomes two; one that ends exactly there ends at 23:59, without an empty second part (L5).
 * No window can cover the shop's minute from 23:59. The result can break the 3-a-day limit (`happyHourProblems`) or the
 * 21 in all: the form says so. Hours that already carry a clock come back as they are; paused ones only get the clock,
 * because a programme saved during a rollback leaves the shop's own times paused without it.
 */
export function toShopClock(h: HappyHours, clock: HappyHourClock, at: Date): HappyHours {
  if (h.clock) return canonicalHappyHours(h);
  if (h.paused) return canonicalHappyHours({ ...h, clock });
  const t = at.getTime();
  const ahead = (shopWall(t, clock) - shopWall(t, undefined)) / 60_000;
  const windows = h.windows.flatMap((w) => {
    const start = minutesOf(w.start);
    const end = minutesOf(w.end);
    if (start === null || end === null) return [];
    const [from, to] = [start + ahead, end + ahead];
    const next = ((w.day % 7) + 1) as Weekday;
    const part = (day: Weekday, a: number, b: number): HappyHourWindow[] =>
      a < b ? [{ ...w, day, start: hhmm(a), end: hhmm(b) }] : [];
    return [
      ...part(w.day, from, Math.min(to, LAST_MINUTE)),
      ...part(next, Math.max(from - DAY_MINUTES, 0), to - DAY_MINUTES),
    ];
  });
  return canonicalHappyHours({ ...h, windows, clock });
}

/** One plain line for the version history when the happy hour changed, else null. */
export function describeHappyHourChange(
  prev: HappyHours | undefined,
  next: HappyHours | undefined,
): string | null {
  const a = canonicalHappyHours(prev ?? NO_HAPPY_HOURS);
  const b = canonicalHappyHours(next ?? NO_HAPPY_HOURS);
  if (sameHappyHours(a, b)) return null;
  const list = (h: HappyHours): string => h.windows.map(windowLabel).join("; ") || "none";
  const parts: string[] = [];
  if (list(a) !== list(b)) parts.push(`Happy hour: ${list(a)} → ${list(b)}`);
  if (a.clock !== b.clock)
    parts.push(`Happy hour times are in ${b.clock ? countryName(b.clock) : "London"} time`);
  if (a.paused !== b.paused) parts.push(b.paused ? "Happy hour paused" : "Happy hour resumed");
  if (a.notify !== b.notify)
    parts.push(b.notify ? "Happy hour start notice on" : "Happy hour start notice off");
  return parts.join(". ");
}
