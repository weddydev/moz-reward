import { networkErrorMessage } from "@/features/auth/network";
import { formatDateTime } from "@/lib/format-date";
import type { OfferPhase } from "@/lib/offers/rules";

/** An action's answer as the client sees it (the server's `Result`, kept here so no server module is imported). */
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };

/**
 * An offer's end in words. `ends_at` is exclusive: an end at a UK midnight (every Daily Drop's) reads as 23:59 the
 * day before; any other end reads as the time the owner chose.
 */
export function endLabel(end: Date): string {
  const at = formatDateTime(end);
  return at.endsWith(", 00:00") ? formatDateTime(new Date(end.getTime() - 60_000)) : at;
}

/** An offer's dates as the Offers page says them (UK time, CLAUDE.md §5: `7 Nov 2026, 17:00`). */
export function offerWhen(o: {
  kind: "shop" | "daily_drop";
  phase: OfferPhase;
  startsAt: string | null;
  endsAt: string | null;
  endedAt: string | null;
}): string {
  const at = (s: string): string => formatDateTime(new Date(s));
  const lastMinute = (s: string): string => endLabel(new Date(s));
  if (o.phase === "draft") {
    if (o.kind === "daily_drop") return "Runs until 23:59 on the day you publish it";
    if (o.startsAt && o.endsAt) return `${at(o.startsAt)} to ${lastMinute(o.endsAt)}`;
    return o.endsAt ? `Until ${lastMinute(o.endsAt)}` : "Dates not set";
  }
  if (o.endedAt) return `Ended early ${at(o.endedAt)}`;
  if (!o.startsAt || !o.endsAt) return "";
  if (o.phase === "scheduled") return `Starts ${at(o.startsAt)}, ends ${lastMinute(o.endsAt)}`;
  if (o.phase === "running") return `Until ${lastMinute(o.endsAt)}`;
  return `Ended ${lastMinute(o.endsAt)}`;
}

/**
 * Runs a server action; a request that never completes (offline, server down) becomes a refusal with the usual
 * words, so a form never hangs.
 */
export async function callAction<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch {
    return { ok: false, error: { code: "INTERNAL", message: networkErrorMessage() } };
  }
}
