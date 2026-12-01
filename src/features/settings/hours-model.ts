import { type HoursInput, MAX_WINDOWS_PER_DAY } from "@/lib/shop-settings";

/**
 * The hours editor's model (P2-05): the week as seven days, each closed or with up to three windows. A window whose
 * closing time is at or before its opening time runs past midnight into the next morning (as validateHours and
 * open-status read it); `00:00` as a closing time is midnight. Pure, so the round trip is tested.
 */
export type HoursWindow = { opens: string; closes: string };
export type DayHours = { weekday: number; windows: HoursWindow[] };

export const WEEKDAYS = [
  { weekday: 1, label: "Monday", short: "Mon" },
  { weekday: 2, label: "Tuesday", short: "Tue" },
  { weekday: 3, label: "Wednesday", short: "Wed" },
  { weekday: 4, label: "Thursday", short: "Thu" },
  { weekday: 5, label: "Friday", short: "Fri" },
  { weekday: 6, label: "Saturday", short: "Sat" },
  { weekday: 7, label: "Sunday", short: "Sun" },
] as const;

/** A freshly opened day, and the window "Add opening time" offers after the last one. */
export const FIRST_WINDOW: HoursWindow = { opens: "09:00", closes: "17:00" };
export const LATER_WINDOW: HoursWindow = { opens: "18:00", closes: "22:00" };

/** `24:00` (the database's end of day) reads as midnight in a time input. */
const forInput = (t: string): string => (t === "24:00" ? "00:00" : t);

export function toWeek(rows: readonly HoursInput[]): DayHours[] {
  return WEEKDAYS.map(({ weekday }) => ({
    weekday,
    windows: rows
      .filter((r) => r.weekday === weekday)
      .map((r) => ({ opens: forInput(r.opens), closes: forInput(r.closes) }))
      .sort((a, b) => a.opens.localeCompare(b.opens)),
  }));
}

export function fromWeek(week: readonly DayHours[]): HoursInput[] {
  return week.flatMap((d) =>
    d.windows.map((w) => ({ weekday: d.weekday, opens: w.opens, closes: w.closes })),
  );
}

export const isOvernight = (w: HoursWindow): boolean => w.closes <= w.opens;

/** "5pm" style, as customer copy (CLAUDE.md §5): `09:00` → 9am, `17:30` → 5:30pm, `00:00` → midnight. */
export function clock(t: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  const min = m[2] ?? "00";
  if ((h === 0 || h === 24) && min === "00") return "midnight";
  if (h === 12 && min === "00") return "noon";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12)}${min === "00" ? "" : `:${min}`}${h < 12 ? "am" : "pm"}`;
}

/** One line per day for the summary under the editor ("9am–5pm, 6pm–2am next day", "Closed"). */
export function dayLine(d: DayHours): string {
  if (d.windows.length === 0) return "Closed";
  return d.windows
    .map((w) => {
      const end = clock(w.closes);
      const next = isOvernight(w) && end !== "midnight" ? " next day" : "";
      return `${clock(w.opens)}–${end}${next}`;
    })
    .join(", ");
}

export const canAddWindow = (d: DayHours): boolean => d.windows.length < MAX_WINDOWS_PER_DAY;

export function addWindow(d: DayHours): DayHours {
  if (!canAddWindow(d)) return d;
  return { ...d, windows: [...d.windows, d.windows.length === 0 ? FIRST_WINDOW : LATER_WINDOW] };
}

/** Copies one day's windows onto the other days given (the "Same as Monday" shortcut is the caller's). */
export function copyDay(
  week: readonly DayHours[],
  from: number,
  to: readonly number[],
): DayHours[] {
  const src = week.find((d) => d.weekday === from);
  if (!src) return [...week];
  return week.map((d) =>
    to.includes(d.weekday) ? { ...d, windows: src.windows.map((w) => ({ ...w })) } : d,
  );
}
