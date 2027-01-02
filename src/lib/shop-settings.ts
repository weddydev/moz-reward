/**
 * Shop settings validation (P2-05, PRODUCT §14). Pure and shared by the settings forms (inline errors) and the
 * server actions (the real check). Nothing is saved when any rule fails.
 */

import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { type Currency, CURRENCY_INFO } from "./money";
import { AMOUNT_PENCE_MAX, QUICK_PICKS, type QuickPick } from "./requests";
import { isShopCategory, type ShopCategory } from "./shop-categories";
import type { CountryCode } from "./countries";
import type { LngLat } from "./geo";

export { isShopCategory, SHOP_CATEGORIES, type ShopCategory } from "./shop-categories";

type Result<E extends string, X = object> = { ok: true } | ({ ok: false; error: E } & X);
type ValueResult<T, E extends string> = { ok: true; value: T } | { ok: false; error: E };

// ---------------------------------------------------------------- VAT

/** HMRC weighted check on the first 7 digits: valid when (sum + check) or (sum + 55 + check) is a multiple of 97. */
function ukVatCheckDigitsOk(nine: string): boolean {
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(nine.charAt(i)) * (8 - i);
  const check = Number(nine.slice(7));
  return (sum + check) % 97 === 0 || (sum + 55 + check) % 97 === 0;
}

/**
 * A UK VAT registration number: `GB` + 9 digits (or 12 with a branch suffix) passing the HMRC check, or
 * `GBGD000`–`GBGD499` (government) / `GBHA500`–`GBHA999` (health authorities). Spaces and case are ignored; the
 * stored form is compact and upper-case.
 */
export function normaliseVatNumber(
  input: string,
  opts: { allowEmpty?: boolean } = {},
): ValueResult<string | null, "vat_invalid"> {
  const compact = input.replace(/\s+/g, "").toUpperCase();
  if (compact === "" && opts.allowEmpty) return { ok: true, value: null };
  const body = compact.startsWith("GB") ? compact.slice(2) : compact;
  const gov = /^(GD|HA)(\d{3})$/.exec(body);
  if (gov) {
    const n = Number(gov[2]);
    const inRange = gov[1] === "GD" ? n <= 499 : n >= 500;
    return inRange ? { ok: true, value: `GB${body}` } : { ok: false, error: "vat_invalid" };
  }
  if (/^\d{9}(\d{3})?$/.test(body) && ukVatCheckDigitsOk(body.slice(0, 9)))
    return { ok: true, value: `GB${body}` };
  return { ok: false, error: "vat_invalid" };
}

// ---------------------------------------------------------------- Place ID

/** Google Place IDs are opaque URL-safe tokens; we check the shape only (no API call). */
const PLACE_ID = /^[A-Za-z0-9_-]{16,256}$/;

export function validatePlaceId(input: string): ValueResult<string | null, "place_id_invalid"> {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: true, value: null };
  return PLACE_ID.test(trimmed)
    ? { ok: true, value: trimmed }
    : { ok: false, error: "place_id_invalid" };
}

// ---------------------------------------------------------------- Hours

export type HoursInput = { weekday: number; opens: string; closes: string };
export const MAX_WINDOWS_PER_DAY = 3;

const DAY_MIN = 24 * 60;
const WEEK_MIN = 7 * DAY_MIN;

/** "HH:MM" strictly; `24:00` only where `allow24`. Null when malformed. */
function minutes(time: string, allow24: boolean): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 24 || (h === 24 && (min !== 0 || !allow24))) return null;
  return h * 60 + min;
}

/**
 * Opening hours as the editor sends them: a day with no rows is closed; `closes <= opens` is an overnight window
 * ending the next morning (as `open-status.ts` reads it). Windows may touch but not overlap, also across midnight
 * and from Sunday into Monday.
 */
export function validateHours(
  rows: readonly HoursInput[],
): Result<"hours_invalid" | "hours_overlap" | "hours_too_many", { weekday: number }> {
  const spans: { start: number; end: number; weekday: number }[] = [];
  const perDay = new Map<number, number>();
  for (const r of rows) {
    const opens = minutes(r.opens, false);
    const closes = minutes(r.closes, true);
    if (!Number.isInteger(r.weekday) || r.weekday < 1 || r.weekday > 7)
      return { ok: false, error: "hours_invalid", weekday: r.weekday };
    if (opens === null || closes === null || opens === closes || (closes === 0 && opens === 0))
      return { ok: false, error: "hours_invalid", weekday: r.weekday };
    const count = (perDay.get(r.weekday) ?? 0) + 1;
    if (count > MAX_WINDOWS_PER_DAY)
      return { ok: false, error: "hours_too_many", weekday: r.weekday };
    perDay.set(r.weekday, count);
    const start = (r.weekday - 1) * DAY_MIN + opens;
    const length = closes > opens ? closes - opens : DAY_MIN - opens + closes;
    spans.push({ start, end: start + length, weekday: r.weekday });
  }
  // On a week circle: a span past the end of Sunday also occupies the start of Monday.
  const unrolled = spans.flatMap((s) =>
    s.end > WEEK_MIN
      ? [s, { start: s.start - WEEK_MIN, end: s.end - WEEK_MIN, weekday: s.weekday }]
      : [s],
  );
  unrolled.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < unrolled.length; i++) {
    const prev = unrolled[i - 1];
    const cur = unrolled[i];
    if (!prev || !cur) continue;
    // The window that starts inside another is the one the owner edits (Monday's, when Sunday runs over).
    if (cur.start < prev.end) return { ok: false, error: "hours_overlap", weekday: cur.weekday };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- Closures

export type ClosureInput = { date: string; note?: string | null };
export const MAX_CLOSURES = 60;
export const CLOSURE_NOTE_MAX = 120;

function realIsoDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

/**
 * Special closures are UK calendar dates (no time, so a DST change day is just a date). Today and later only;
 * `today` is the London date of "now" (src/lib/time.ts `londonDate`).
 */
export function validateClosures(
  rows: readonly ClosureInput[],
  today: string,
): Result<
  "closure_invalid" | "closure_past" | "closure_duplicate" | "closure_too_many",
  { date?: string }
> {
  if (rows.length > MAX_CLOSURES) return { ok: false, error: "closure_too_many" };
  const seen = new Set<string>();
  for (const r of rows) {
    if (!realIsoDate(r.date) || (r.note != null && r.note.length > CLOSURE_NOTE_MAX))
      return { ok: false, error: "closure_invalid", date: r.date };
    if (r.date < today) return { ok: false, error: "closure_past", date: r.date };
    if (seen.has(r.date)) return { ok: false, error: "closure_duplicate", date: r.date };
    seen.add(r.date);
  }
  return { ok: true };
}

// ---------------------------------------------------------------- Profile

export const PROFILE_LIMITS = { name: 80, tradingName: 80, description: 500 } as const;

export type ProfileInput = {
  name: string;
  tradingName: string;
  category: string;
  description: string;
  phone: string;
};
export type Profile = {
  name: string;
  tradingName: string | null;
  category: ShopCategory;
  description: string | null;
  phone: string | null;
};
type ProfileField = keyof ProfileInput;

const oneLine = (s: string): string => s.trim().replace(/\s+/g, " ");

/** The regions a shop's phone may be from: the UK takes its Crown Dependencies too. */
const PHONE_REGIONS: Record<CountryCode, readonly string[]> = {
  GB: ["GB", "GG", "JE", "IM"],
  SA: ["SA"],
  IN: ["IN"],
  PK: ["PK"],
};

/**
 * A business phone (landline or mobile) from the shop's country, as E.164; null when it isn't one (DI-01). A
 * local-format number is read with the shop's country; one typed with another country's code is refused.
 */
export function phoneE164(input: string, country: CountryCode): string | null {
  const parsed = parsePhoneNumberFromString(input.trim(), country);
  if (!parsed?.isValid() || !PHONE_REGIONS[country].includes(parsed.country ?? "")) return null;
  return parsed.number;
}

/** A UK (or Crown Dependency) phone number, landline or mobile, as E.164; null when it isn't one. */
export const ukPhoneE164 = (input: string): string | null => phoneE164(input, "GB");

/** The one wording wherever a number others call is typed: a shop's public phone, a listing's contact number. */
export const PREMIUM_PHONE_MESSAGE =
  "Please use a normal phone number. Premium-rate numbers can't be shown.";

/**
 * Numbers that cost the caller a lot (P5-14). UK by prefix: 09 and 070 (personal numbers, charged alike); 084 and 087
 * stay, which libphonenumber also calls premium. The others are its full metadata's premium ranges, whole numbers only
 * (an Indian landline of code 1862 starts alike); that metadata is too big to import here, so the test compares.
 */
const PREMIUM_PHONES = [/^\+44(9|70)/, /^\+966925\d{6}$/, /^\+91186[12]\d{9}$/, /^\+92900\d{5}$/];

/**
 * Whether an E.164 number may not be shown for others to call. Not part of `phoneE164` or `validateProfile`: an
 * application's own number isn't shown, and a shop saved with one earlier still moves (`shop-move/app-rules.ts`).
 */
export const isPremiumPhone = (e164: string): boolean => PREMIUM_PHONES.some((r) => r.test(e164));

/** The profile card. Empty optional fields are stored as null; the field that failed is named for the form. */
export function validateProfile(
  input: ProfileInput,
  /** DI-01: the shop's country (from its row, never the client); its phone is checked in that country. */
  country: CountryCode = "GB",
): { ok: true; value: Profile } | { ok: false; error: "profile_invalid"; field: ProfileField } {
  const bad = (field: ProfileField) => ({
    ok: false as const,
    error: "profile_invalid" as const,
    field,
  });
  const name = oneLine(input.name);
  if (name === "" || name.length > PROFILE_LIMITS.name) return bad("name");
  const tradingName = oneLine(input.tradingName);
  if (tradingName.length > PROFILE_LIMITS.tradingName) return bad("tradingName");
  if (!isShopCategory(input.category)) return bad("category");
  const description = input.description.trim();
  if (description.length > PROFILE_LIMITS.description) return bad("description");
  let phone: string | null = null;
  if (input.phone.trim() !== "") {
    phone = phoneE164(input.phone, country);
    if (!phone) return bad("phone");
  }
  return {
    ok: true,
    value: {
      name,
      tradingName: tradingName || null,
      category: input.category,
      description: description || null,
      phone,
    },
  };
}

// ---------------------------------------------------------------- Quick picks

/** Over £10,000 is a typo, not a usual price. */
export const QUICK_PICK_PRICE_MAX_PENCE = 1_000_000;
/** DI-03: the same bound in the shop's currency, never above what one award may carry. */
export const quickPickPriceMax = (currency: Currency): number =>
  Math.min(QUICK_PICK_PRICE_MAX_PENCE * CURRENCY_INFO[currency].perPound, AMOUNT_PENCE_MAX);

/** The approve form's quick picks (P2-02): ≤ QUICK_PICKS.max, labels unique ignoring case, prices whole pence. */
export function validateQuickPicks(
  picks: readonly QuickPick[],
  currency: Currency = "GBP",
): ValueResult<
  QuickPick[],
  "quick_picks_too_many" | "quick_pick_invalid" | "quick_pick_duplicate"
> {
  if (picks.length > QUICK_PICKS.max) return { ok: false, error: "quick_picks_too_many" };
  const seen = new Set<string>();
  const value: QuickPick[] = [];
  for (const p of picks) {
    const label = oneLine(p.label);
    const price = p.pricePence;
    if (label === "" || label.length > QUICK_PICKS.labelMax)
      return { ok: false, error: "quick_pick_invalid" };
    if (
      price !== null &&
      (!Number.isInteger(price) || price < 1 || price > quickPickPriceMax(currency))
    )
      return { ok: false, error: "quick_pick_invalid" };
    const key = label.toLowerCase();
    if (seen.has(key)) return { ok: false, error: "quick_pick_duplicate" };
    seen.add(key);
    value.push({ label, pricePence: price });
  }
  return { ok: true, value };
}

// ---------------------------------------------------------------- Location pin

/** A generous box around the UK, the Channel Islands and the Isle of Man. */
const UK_BOUNDS = { south: 49.0, north: 61.0, west: -8.8, east: 1.9 } as const;
/** How far the owner may drag the pin from the postcode's centre (a rural postcode can span a couple of km). */
export const PIN_MAX_METRES = 2_000;

/** Great-circle distance (haversine, mean Earth radius). */
export function distanceMetres(a: LngLat, b: LngLat): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The shop's map pin: inside the UK, and within PIN_MAX_METRES of the postcode's centre when postcodes.io gave
 * one. When it couldn't (down or slow), the owner's pin stands on its own (edge case: manual pin still works).
 */
export function validatePin(
  pin: LngLat,
  postcodeCentre: LngLat | null,
): Result<"pin_outside_uk" | "pin_too_far"> {
  const inUk =
    Number.isFinite(pin.lat) &&
    Number.isFinite(pin.lng) &&
    pin.lat >= UK_BOUNDS.south &&
    pin.lat <= UK_BOUNDS.north &&
    pin.lng >= UK_BOUNDS.west &&
    pin.lng <= UK_BOUNDS.east;
  if (!inUk) return { ok: false, error: "pin_outside_uk" };
  if (postcodeCentre && distanceMetres(pin, postcodeCentre) > PIN_MAX_METRES)
    return { ok: false, error: "pin_too_far" };
  return { ok: true };
}
