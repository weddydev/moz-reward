/**
 * Featured slots (P3-13, PRODUCT §10, §16; COMPLIANCE §6): a shop's paid place in the offers feed's Featured block,
 * booked by an admin owner or finance for `[startsAt, endsAt)`. Pure: no database, no clock (callers pass `now`).
 *
 * The wall is the database (`featured_slots_guard`, migrations 0091 and 0162, under one advisory lock): at most 3 slots
 * at any instant in each shop country (IC-2), and one shop never holds two slots at once. `peakOverlap` is the same count in TypeScript, so the page can
 * say how full a window is and the unit tests pin the rule's edges (touching ends share no instant).
 */
import { z } from "zod";
import { PAYMENT_INPUT } from "./billing";
import { COUNTRIES, type CountryCode } from "./countries";
import { FEATURED_MAX } from "./offers/feed";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const FEATURED_LIMITS = {
  /** PRODUCT §10/§16: at most 3 featured shops at any instant in each country (the feed also shows at most 3). */
  maxConcurrent: FEATURED_MAX,
  /** A slot's shortest and longest run (DECISIONS 5 Dec "P3-13"). */
  minMinutes: 60,
  maxDays: 92,
  /** How far ahead a slot may start. */
  maxAheadDays: 366,
  /** A start this far in the past still counts as "now" (the form was open a moment). */
  pastSkewMs: 5 * MINUTE,
} as const;

export const FEATURED_MESSAGES = {
  startPast: "The start can't be in the past.",
  startTooFar: "A slot can start up to a year ahead.",
  endBeforeStart: "The end must be after the start.",
  tooShort: "A slot runs for at least an hour.",
  tooLong: "A slot runs for up to 92 days.",
  startLocked: "This slot has started, so only its end can change.",
  endPast: "The end can't be in the past.",
  /** Three places per country (IC-2): outside the UK the message says which country is full. */
  full: (country: CountryCode = "GB"): string =>
    `Three shops ${country === "GB" ? "" : `in ${COUNTRIES[country].name} `}are already featured for part of that time. Pick another time, or cancel a slot first.`,
  shopOverlap: "This shop already has a slot for part of that time.",
  notAllowed: (status: string): string => `This shop can't be featured while it is ${status}.`,
  ended: "This slot has ended, so it can't be changed.",
  cancelled: "This slot was cancelled, so it can't be changed.",
  noShop: "No shop has that code.",
} as const;

/** A slot's time window, `[startsAt, endsAt)` (the end is exclusive). */
export type SlotWindow = { startsAt: Date; endsAt: Date };
export type Slot = SlotWindow & { cancelledAt: Date | null };
export type SlotPhase = "upcoming" | "running" | "ended" | "cancelled";

/** Where a slot stands at `now`. */
export function slotPhase(slot: Slot, now: Date): SlotPhase {
  if (slot.cancelledAt) return "cancelled";
  const t = now.getTime();
  if (t < slot.startsAt.getTime()) return "upcoming";
  if (t < slot.endsAt.getTime()) return "running";
  return "ended";
}

/** Is `nowMs` inside the window (start inclusive, end exclusive)? The feed re-checks this at every render. */
export const inWindow = (
  w: { startsAt: string | Date; endsAt: string | Date },
  nowMs: number,
): boolean => new Date(w.startsAt).getTime() <= nowMs && nowMs < new Date(w.endsAt).getTime();

/**
 * The most `others` running at one instant inside `w` (cancelled ones already left out by the caller). The count
 * only rises at a start, so it is enough to count at `w`'s start and at every other start inside `w`.
 */
export function peakOverlap(others: readonly SlotWindow[], w: SlotWindow): number {
  const s = w.startsAt.getTime();
  const e = w.endsAt.getTime();
  const instants = [s, ...others.map((o) => o.startsAt.getTime()).filter((t) => t > s && t < e)];
  let peak = 0;
  for (const t of instants) {
    const n = others.filter((o) => o.startsAt.getTime() <= t && t < o.endsAt.getTime()).length;
    if (n > peak) peak = n;
  }
  return peak;
}

export type WindowProblem = { field: "startsAt" | "endsAt"; message: string } | null;

/**
 * Is a window one an admin may book (or move a slot to)? `started` = editing a running slot: its start can't move
 * and only the end is checked against `now`.
 */
export function slotWindowProblem(
  w: SlotWindow,
  now: Date,
  opts: { started?: { startsAt: Date } } = {},
): WindowProblem {
  const s = w.startsAt.getTime();
  const e = w.endsAt.getTime();
  const t = now.getTime();
  if (opts.started) {
    if (s !== opts.started.startsAt.getTime())
      return { field: "startsAt", message: FEATURED_MESSAGES.startLocked };
  } else {
    if (s < t - FEATURED_LIMITS.pastSkewMs)
      return { field: "startsAt", message: FEATURED_MESSAGES.startPast };
    if (s > t + FEATURED_LIMITS.maxAheadDays * DAY)
      return { field: "startsAt", message: FEATURED_MESSAGES.startTooFar };
  }
  if (e <= s) return { field: "endsAt", message: FEATURED_MESSAGES.endBeforeStart };
  if (e <= t) return { field: "endsAt", message: FEATURED_MESSAGES.endPast };
  if (e - s < FEATURED_LIMITS.minMinutes * MINUTE)
    return { field: "endsAt", message: FEATURED_MESSAGES.tooShort };
  if (e - s > FEATURED_LIMITS.maxDays * DAY)
    return { field: "endsAt", message: FEATURED_MESSAGES.tooLong };
  return null;
}

const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

export const SLOT_CREATE_INPUT = z
  .object({
    shopCode: z.string().trim().min(1, "Enter the shop code.").max(16),
    startsAt: instant,
    endsAt: instant,
    /** One per form: a retry or a double submit books the slot once. */
    requestId: z.uuid(),
  })
  .strict();
export type SlotCreateInput = z.input<typeof SLOT_CREATE_INPUT>;

export const SLOT_EDIT_INPUT = z
  .object({ slotId: z.uuid(), startsAt: instant, endsAt: instant })
  .strict();
export type SlotEditInput = z.input<typeof SLOT_EDIT_INPUT>;

export const SLOT_CANCEL_INPUT = z.object({ slotId: z.uuid() }).strict();

export const SLOT_PAYMENT_INPUT = z.object({ slotId: z.uuid(), payment: PAYMENT_INPUT }).strict();
export type SlotPaymentInput = z.input<typeof SLOT_PAYMENT_INPUT>;
