/**
 * [IC-3] The happy-hour reader as it ran before IC-3 (main, 29 Dec 2026), frozen: a rollback puts exactly this code back
 * in front of rows the new code wrote. Never update it with `src/lib/loyalty/happy-hour.ts`.
 */
import { londonDate, lastLondonInstant, londonInstant } from "@/lib/time";

type OldWindow = { day: number; start: string; end: string; percent: number };
export type OldHappyHours = { paused: boolean; notify: boolean; windows: OldWindow[] };

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const byDayThenStart = (a: OldWindow, b: OldWindow): number =>
  a.day - b.day || minutes(a.start) - minutes(b.start);

/** Read from the row, and written back by a programme save (`latest.happyHours`): unknown keys are dropped. */
export function oldCanonicalHappyHours(h: OldHappyHours): OldHappyHours {
  return {
    paused: h.paused,
    notify: h.notify,
    windows: [...h.windows]
      .sort(byDayThenStart)
      .map((w) => ({ day: w.day, start: w.start, end: w.end, percent: w.percent })),
  };
}

/** The old `activeWindowAt`: London time, whatever the shop's country. */
export function oldActiveWindowAt(h: OldHappyHours | undefined, at: Date): OldWindow | null {
  if (!h || h.paused) return null;
  const date = londonDate(at);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const wall = (hhmm: string): number => Date.parse(`${date}T${hhmm}:00Z`);
  for (const w of [...h.windows].sort(byDayThenStart)) {
    if (w.day !== (weekday === 0 ? 7 : weekday)) continue;
    const t = at.getTime();
    if (londonInstant(wall(w.start)) <= t && t < lastLondonInstant(wall(w.end))) return w;
  }
  return null;
}

/** The old notice sweep's filter: `notify AND NOT paused AND windows > 0`. */
export const oldSweepTakes = (h: OldHappyHours): boolean =>
  h.notify && !h.paused && h.windows.length > 0;
