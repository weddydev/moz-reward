/**
 * Shop settings validation (P2-05, PRODUCT §14). Pure and shared by the settings forms (inline errors) and the
 * server actions (the real check). Nothing is saved when any rule fails.
 */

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
