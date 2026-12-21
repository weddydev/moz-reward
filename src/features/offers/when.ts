import { formatDateTime } from "@/lib/format-date";
import type { OfferPhase } from "@/lib/offers/rules";

/**
 * An offer's end in words. `ends_at` is exclusive: an end at the shop's midnight (every UK Daily Drop's) reads as 23:59
 * the day before; any other end reads as the time the owner chose. On the shop's clock (DI-03; UK time without one).
 */
export function endLabel(end: Date, country?: string): string {
  const at = formatDateTime(end, country);
  return at.endsWith(", 00:00") ? formatDateTime(new Date(end.getTime() - 60_000), country) : at;
}

/**
 * An offer's dates as the Offers page says them (the shop's clock, CLAUDE.md §5: `7 Nov 2026, 17:00`). `dropEnds`: when
 * a Drop ends on a non-UK shop's clock (`dropEndTime`).
 */
export function offerWhen(
  o: {
    kind: "shop" | "daily_drop";
    phase: OfferPhase;
    startsAt: string | null;
    endsAt: string | null;
    endedAt: string | null;
  },
  country?: string,
  dropEnds: string | null = null,
): string {
  const at = (s: string): string => formatDateTime(new Date(s), country);
  const lastMinute = (s: string): string => endLabel(new Date(s), country);
  if (o.phase === "draft") {
    if (o.kind === "daily_drop")
      return dropEnds
        ? `Runs until the next ${dropEnds} after you publish it`
        : "Runs until 23:59 on the day you publish it";
    if (o.startsAt && o.endsAt) return `${at(o.startsAt)} to ${lastMinute(o.endsAt)}`;
    return o.endsAt ? `Until ${lastMinute(o.endsAt)}` : "Dates not set";
  }
  if (o.endedAt) return `Ended early ${at(o.endedAt)}`;
  if (!o.startsAt || !o.endsAt) return "";
  if (o.phase === "scheduled") return `Starts ${at(o.startsAt)}, ends ${lastMinute(o.endsAt)}`;
  if (o.phase === "running") return `Until ${lastMinute(o.endsAt)}`;
  return `Ended ${lastMinute(o.endsAt)}`;
}
