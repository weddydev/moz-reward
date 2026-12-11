/**
 * The UK day for integration tests whose rows must fall on the database's "today" (KI-349). Triggers stamp
 * `uk_day` / `week_start` from `started_at` in Europe/London, and the code reads today from `now()`, so a row
 * dated "10 minutes ago" lands on yesterday just after UK midnight (and last week on Monday morning).
 */
const DAY = 86_400_000;
const LONDON = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Milliseconds since the current UK day began, by the London wall clock. */
export function msSinceUkMidnight(now = Date.now()): number {
  const parts = LONDON.formatToParts(now);
  const n = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return ((n("hour") * 60 + n("minute")) * 60 + n("second")) * 1000 + (now % 1000);
}

/** An age that keeps a row on the current UK day: `ms`, or less just after midnight (5 s to spare). */
export function todayAgo(ms: number, now = Date.now()): number {
  return Math.max(0, Math.min(ms, msSinceUkMidnight(now) - 5_000));
}

/** How long until the UK clock is at least `margin` away from midnight on both sides (0 most of the day). */
export function msToClearOfUkMidnight(margin: number, now = Date.now()): number {
  const since = msSinceUkMidnight(now);
  if (since < margin) return margin - since;
  if (since > DAY - margin) return DAY - since + margin;
  return 0;
}

/**
 * Waits out the minute either side of UK midnight (at most twice the margin, once a day), so one file's rows and
 * the code's "today" stay on the same UK day while it runs. For `beforeAll` with a timeout above 2 × margin.
 */
export async function clearOfUkMidnight(margin = 60_000): Promise<void> {
  const wait = msToClearOfUkMidnight(margin);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}
