/**
 * Happy hour gold (P3-09, PRODUCT §10). Pure: the settings editor, the save service, the engine's caller (approvals),
 * the approve panel's live preview, the badges and the start-notice sweep all read these rules.
 *
 * Windows belong to the versioned programme (`ProgrammeVersion.happyHours`), so the multiplier a request gets is the
 * one in force at its server `requestedAt` (`happyHourMultipliers`): pausing or editing later never changes it.
 *
 * Times are wall-clock minutes on one day (`HH:MM`, start inclusive, end exclusive, end ≤ 23:59), in London unless the
 * happy hours carry a `clock` (IC-3): then day and time are that country's, which never changes its clocks. The clock
 * is stored with the windows, so an old version keeps its meaning and no caller has to know the shop's country.
 *
 * A window's span on a given date runs from the first instant its start is on the clock to the last instant its end is
 * (`windowSpan`), so on London's March change day 01:00–03:00 lasts 1 h (01:00–02:00 never happens) and on the October
 * day 01:00–02:00 covers both repeated hours.
 */
import { type CountryCode, countryName } from "@/lib/countries";
import { addDays, lastLondonInstant, shopDate, shopInstant, shopWall } from "@/lib/time";
import { type VersionDates, versionActiveAt } from "./programme";
import type { Multiplier } from "./engine";

export const HAPPY_HOUR_PERCENTS = [150, 200, 300] as const;
export type HappyHourPercent = (typeof HAPPY_HOUR_PERCENTS)[number];

/** A stored percent (smallint column, DB CHECK 150/200/300) as the narrow type; any other value is a bug, so it throws. */
export function asHappyHourPercent(value: number): HappyHourPercent {
  const found = HAPPY_HOUR_PERCENTS.find((p) => p === value);
  if (found === undefined) throw new Error(`Unexpected happy hour percent: ${String(value)}`);
  return found;
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const WEEKDAY_NAMES: Readonly<Record<Weekday, string>> = {
  1: "Monday",
  2: "Tuesday",
  3: "Wednesday",
  4: "Thursday",
  5: "Friday",
  6: "Saturday",
  7: "Sunday",
};

export type HappyHourWindow = {
  day: Weekday;
  /** `HH:MM`, on the happy hours' clock (London without one). */
  start: string;
  /** `HH:MM`, later than `start` on the same day. */
  end: string;
  percent: HappyHourPercent;
};

/** IC-3: the clocks windows can carry; London is the absence of one, so UK rows stay the same text. */
export const HAPPY_HOUR_CLOCKS = ["SA", "IN", "PK"] as const satisfies readonly Exclude<
  CountryCode,
  "GB"
>[];
export type HappyHourClock = (typeof HAPPY_HOUR_CLOCKS)[number];
const isClock = (v: unknown): v is HappyHourClock =>
  (HAPPY_HOUR_CLOCKS as readonly unknown[]).includes(v);

export type HappyHours = {
  /** Paused: no window applies (badges, multiplier, notice), the windows are kept. */
  paused: boolean;
  /** Send members a marketing notice when a window starts (PRODUCT §9 rules; counts toward the shop's cap). */
  notify: boolean;
  windows: HappyHourWindow[];
  /** The country whose clock the windows are on; missing = London. */
  clock?: HappyHourClock;
};

/**
 * `loyalty_programs.happy_hours` as stored (security check H1). Code from before IC-3 drops `clock` and would pay a
 * Riyadh window on London time after a rollback, so a clocked row always says `paused: true`, which that code obeys,
 * and keeps its real state in `on`. A London row is as it always was.
 */
export type StoredHappyHours =
  | { paused: boolean; notify: boolean; windows: HappyHourWindow[]; clock?: never; on?: never }
  | {
      paused: true;
      notify: boolean;
      windows: HappyHourWindow[];
      clock: HappyHourClock;
      on: boolean;
    };

export const NO_HAPPY_HOURS: HappyHours = { paused: false, notify: false, windows: [] };

/** Windows per weekday and in all (PRODUCT is silent: 3 a day covers lunch, afternoon and evening; DECISIONS). */
export const HAPPY_HOUR_LIMITS = { perDay: 3, total: 21 } as const;

export const HAPPY_HOUR_SOURCE = "happy_hour";

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight for `HH:MM` (00:00–23:59), else null. */
export function minutesOf(hhmm: string): number | null {
  const m = HHMM.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** "1.5×", "2×", "3×". */
export const multiplierLabel = (percent: number): string =>
  `${String(percent / 100).replace(/\.0+$/, "")}×`;

/** "5pm", "3:30pm", "12am" (UK copy, CLAUDE.md §5). */
export function timeLabel(hhmm: string): string {
  const mins = minutesOf(hhmm) ?? 0;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0
    ? `${String(h12)}${suffix}`
    : `${String(h12)}:${String(m).padStart(2, "0")}${suffix}`;
}

/** "Fri 3pm–5pm · 2×". */
export const windowLabel = (w: HappyHourWindow): string =>
  `${WEEKDAY_NAMES[w.day].slice(0, 3)} ${timeLabel(w.start)}–${timeLabel(w.end)} · ${multiplierLabel(w.percent)}`;

const byDayThenStart = (a: HappyHourWindow, b: HappyHourWindow): number =>
  a.day - b.day || (minutesOf(a.start) ?? 0) - (minutesOf(b.start) ?? 0);

/** Canonical form (windows sorted by day then start, no key for London), for comparison. Storage: `happyHoursToStored`. */
export function canonicalHappyHours(h: HappyHours): HappyHours {
  return {
    paused: h.paused,
    notify: h.notify,
    windows: [...h.windows]
      .sort(byDayThenStart)
      .map((w) => ({ day: w.day, start: w.start, end: w.end, percent: w.percent })),
    ...(h.clock ? { clock: h.clock } : {}),
  };
}

/** What is written to the row (`StoredHappyHours`). */
export function happyHoursToStored(h: HappyHours): StoredHappyHours {
  const { clock, ...london } = canonicalHappyHours(h);
  return clock ? { ...london, paused: true, clock, on: !h.paused } : london;
}

/**
 * The one reader of a stored row. Fails closed: a clocked row is on only when it says so (`on: true`), and a clock this
 * release doesn't know pauses the windows instead of running them on London time.
 */
export function happyHoursFromStored(row: StoredHappyHours): HappyHours {
  const { clock, on, paused, notify, windows } = row as Omit<HappyHours, "clock"> & {
    clock?: unknown;
    on?: unknown;
  };
  if (clock === undefined) return canonicalHappyHours({ paused, notify, windows });
  return isClock(clock)
    ? canonicalHappyHours({ paused: on !== true, notify, windows, clock })
    : canonicalHappyHours({ paused: true, notify, windows });
}

export const sameHappyHours = (a: HappyHours, b: HappyHours): boolean =>
  JSON.stringify(canonicalHappyHours(a)) === JSON.stringify(canonicalHappyHours(b));

export type HappyHourProblem = { index: number; field: "start" | "end" | "day"; message: string };

export const HAPPY_HOUR_MESSAGES = {
  badTime: "Enter a time like 15:00.",
  endBeforeStart:
    "The end must be later than the start on the same day. For a window past midnight, add one for each day.",
  overlap: (other: HappyHourWindow) =>
    `This overlaps ${timeLabel(other.start)}–${timeLabel(other.end)} on the same day.`,
  perDay: `At most ${String(HAPPY_HOUR_LIMITS.perDay)} windows a day.`,
} as const;

/**
 * What is wrong with a list of windows (empty = fine): bad times, an end not after its start (a window across
 * midnight too: split it), more than 3 a day, or two windows on one day that overlap (touching ends are fine).
 */
export function happyHourProblems(windows: readonly HappyHourWindow[]): HappyHourProblem[] {
  const problems: HappyHourProblem[] = [];
  const valid: { index: number; w: HappyHourWindow; from: number; to: number }[] = [];
  windows.forEach((w, index) => {
    const from = minutesOf(w.start);
    const to = minutesOf(w.end);
    if (from === null)
      problems.push({ index, field: "start", message: HAPPY_HOUR_MESSAGES.badTime });
    if (to === null) problems.push({ index, field: "end", message: HAPPY_HOUR_MESSAGES.badTime });
    if (from === null || to === null) return;
    if (to <= from) {
      problems.push({ index, field: "end", message: HAPPY_HOUR_MESSAGES.endBeforeStart });
      return;
    }
    valid.push({ index, w, from, to });
  });
  for (const day of WEEKDAYS) {
    const onDay = valid.filter((x) => x.w.day === day);
    if (onDay.length > HAPPY_HOUR_LIMITS.perDay) {
      for (const x of onDay.slice(HAPPY_HOUR_LIMITS.perDay))
        problems.push({ index: x.index, field: "day", message: HAPPY_HOUR_MESSAGES.perDay });
    }
    for (let i = 0; i < onDay.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = onDay[i];
        const b = onDay[j];
        if (a && b && a.from < b.to && b.from < a.to)
          problems.push({
            index: a.index,
            field: "start",
            message: HAPPY_HOUR_MESSAGES.overlap(b.w),
          });
      }
    }
  }
  return problems.sort((a, b) => a.index - b.index);
}

/** True when the happy hours can ever apply (not paused, at least one window): a badge is worth placing. */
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

export const hasWindows = (h: HappyHours | null | undefined): h is HappyHours =>
  h != null && !h.paused && h.windows.length > 0;

/** The ISO weekday of a calendar date (YYYY-MM-DD). */
export function weekdayOf(isoDate: string): Weekday {
  const d = new Date(`${isoDate}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return (d === 0 ? 7 : d) as Weekday;
}

/** The instants a window runs on a date of its clock (London without one): [startsAt, endsAt). */
export function windowSpan(
  isoDate: string,
  w: Pick<HappyHourWindow, "start" | "end">,
  clock?: HappyHourClock,
): { startsAt: Date; endsAt: Date } {
  const wall = (hhmm: string): number => Date.parse(`${isoDate}T${hhmm}:00Z`);
  return {
    startsAt: new Date(shopInstant(wall(w.start), clock)),
    // Only London repeats an hour, so only there is the last instant another one.
    endsAt: new Date(clock ? shopInstant(wall(w.end), clock) : lastLondonInstant(wall(w.end))),
  };
}

export type ActiveWindow = HappyHourWindow & { startsAt: Date; endsAt: Date };

/** The window running at `at` (the first by start if two spans meet in the October repeat), or null. */
export function activeWindowAt(h: HappyHours | undefined, at: Date): ActiveWindow | null {
  if (!h || h.paused) return null;
  const date = shopDate(at, h.clock);
  const day = weekdayOf(date);
  const t = at.getTime();
  for (const w of [...h.windows].sort(byDayThenStart)) {
    if (w.day !== day || minutesOf(w.start) === null || minutesOf(w.end) === null) continue;
    const span = windowSpan(date, w, h.clock);
    if (span.startsAt.getTime() <= t && t < span.endsAt.getTime()) return { ...w, ...span };
  }
  return null;
}

type WithHappyHours = VersionDates & { happyHours?: HappyHours };

/** The happy hour in force at `at` under the programme version active then (the earn rules' version), or null. */
export function happyHourAt(versions: readonly WithHappyHours[], at: Date): ActiveWindow | null {
  return activeWindowAt(versionActiveAt(versions, at)?.happyHours, at);
}

/** The engine's multipliers for a request made at `requestedAt` (server receipt time, PRODUCT §5). */
export function happyHourMultipliers(
  versions: readonly WithHappyHours[],
  requestedAt: Date,
): Multiplier[] {
  const w = happyHourAt(versions, requestedAt);
  return w ? [{ source: HAPPY_HOUR_SOURCE, percent: w.percent }] : [];
}

/** How far ahead `nextChangeAt` looks: a week covers every weekday. */
const LOOKAHEAD_DAYS = 8;

/**
 * The next instant after `at` when a window starts or ends (a badge re-checks then), or null with no windows. The
 * spans come from the same rule as `activeWindowAt`, so the two agree.
 */
export function nextChangeAt(h: HappyHours | undefined, at: Date): Date | null {
  if (!h || h.paused || h.windows.length === 0) return null;
  const t = at.getTime();
  const today = shopDate(at, h.clock);
  let best: number | null = null;
  for (let d = -1; d <= LOOKAHEAD_DAYS; d++) {
    const date = addDays(today, d);
    const day = weekdayOf(date);
    for (const w of h.windows) {
      if (w.day !== day || minutesOf(w.start) === null || minutesOf(w.end) === null) continue;
      const span = windowSpan(date, w, h.clock);
      for (const edge of [span.startsAt.getTime(), span.endsAt.getTime()]) {
        if (edge > t && (best === null || edge < best)) best = edge;
      }
    }
  }
  return best === null ? null : new Date(best);
}

/** The next window to start after `at` (within a week), with its span, or null. */
export function nextWindowAfter(h: HappyHours | undefined, at: Date): ActiveWindow | null {
  if (!hasWindows(h)) return null;
  const t = at.getTime();
  const today = shopDate(at, h.clock);
  let best: ActiveWindow | null = null;
  for (let d = 0; d <= LOOKAHEAD_DAYS; d++) {
    const date = addDays(today, d);
    const day = weekdayOf(date);
    for (const w of h.windows) {
      if (w.day !== day || minutesOf(w.start) === null || minutesOf(w.end) === null) continue;
      const span = windowSpan(date, w, h.clock);
      if (span.startsAt.getTime() > t && (!best || span.startsAt < best.startsAt))
        best = { ...w, ...span };
    }
  }
  return best;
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

export type HappyHourStatus =
  | { kind: "none" }
  | { kind: "paused" }
  | { kind: "on"; text: string }
  | { kind: "next"; text: string };

/**
 * The Overview's line (P3-09, PRODUCT §14 "happy hour status") at `at`. 24-hour times, as the request rows beside it
 * (one format per screen, P5-09).
 */
export function happyHourStatus(h: HappyHours | null | undefined, at: Date): HappyHourStatus {
  if (!h || h.windows.length === 0) return { kind: "none" };
  if (h.paused) return { kind: "paused" };
  const on = activeWindowAt(h, at);
  if (on) return { kind: "on", text: `${multiplierLabel(on.percent)} gold until ${on.end}` };
  const next = nextWindowAfter(h, at);
  return next
    ? {
        kind: "next",
        text: `${WEEKDAY_NAMES[next.day].slice(0, 3)} ${next.start}–${next.end} · ${multiplierLabel(next.percent)}`,
      }
    : { kind: "none" };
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
