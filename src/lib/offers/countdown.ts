/**
 * Countdowns on the server's clock (P3-05, COMPLIANCE §6: urgency is always true). Pure and client-safe.
 */
import { formatDate } from "@/lib/format-date";

/** "Ends 4 Dec 2026". The end is exclusive: an offer that runs to midnight ends on the day before (on the shop's clock, DI-03). */
export const lastDayText = (endsAt: string, country?: string): string =>
  `Ends ${formatDate(new Date(Date.parse(endsAt) - 1), country)}`;

/**
 * How far the server's clock is ahead of this browser's. A server time is never newer than the moment it is read
 * (it travelled, or the page came back from the browser's cache), so the largest estimate seen is the closest.
 */
export const estimateOffset = (
  previous: number | null,
  serverNowMs: number,
  clientNowMs: number,
): number => Math.max(previous ?? -Infinity, serverNowMs - clientNowMs);

/** "Ends in 5h 24m", "Ends in 24m 31s", "Ends in 9s", "Ended". */
export function countdownText(remainingMs: number): string {
  if (remainingMs <= 0) return "Ended";
  // Rounded up in the last second, so it never reads "0s" while the offer still runs.
  const total = Math.max(1, Math.floor(remainingMs / 1_000));
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const s = total % 60;
  if (h > 0) return `Ends in ${String(h)}h ${String(m)}m`;
  return m > 0 ? `Ends in ${String(m)}m ${String(s)}s` : `Ends in ${String(s)}s`;
}
