import { createHash } from "node:crypto";
import { londonDate, londonWeekStart } from "@/lib/time";

/**
 * Entity kinds of the rules that count over a window (P4-08 plan §1). `fraud_flags` keeps one row per
 * `(rule, entity, entity_id)` ever, so a counting rule puts its window in the entity id: the next UK day, ISO week
 * or month can raise a new flag, repeats in the same window can't.
 */
export const WINDOW_ENTITY_KINDS = [
  "game_player_day",
  "customer_day",
  "staff_customer_week",
  "device_month",
  "user_day",
  "referrer_day",
] as const;
export type WindowEntityKind = (typeof WINDOW_ENTITY_KINDS)[number];

/**
 * A name-based UUID (sha-256, version 8) of `kind:part:part…`. Parts are lower-cased (uuids, dates, browser
 * families) and may not be empty or hold the `:` separator, so two different windows never share a name.
 */
export function windowEntityId(kind: WindowEntityKind, parts: readonly string[]): string {
  if (parts.length === 0) throw new RangeError("a window entity needs at least one part");
  for (const part of parts) {
    if (part.length === 0 || part.includes(":")) {
      throw new RangeError(`window entity part must be non-empty and free of ":" (${kind})`);
    }
  }
  const h = createHash("sha256")
    .update(`${kind}:${parts.map((p) => p.toLowerCase()).join(":")}`)
    .digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x80;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

/** P4-07's game flag entity: one player and UK day (same value as before the move, so open flags still dedupe). */
export const playerDayId = (userId: string, ukDay: string): string =>
  windowEntityId("game_player_day", [userId, ukDay]);

/** The UK (Europe/London) calendar day of `at`, YYYY-MM-DD. */
export const ukDayKey = (at: Date): string => londonDate(at);

/** The Monday (YYYY-MM-DD) of the London ISO week of `at`. */
export const ukWeekKey = (at: Date): string => londonWeekStart(at);

/** The UK calendar month of `at`, YYYY-MM. */
export const ukMonthKey = (at: Date): string => londonDate(at).slice(0, 7);
