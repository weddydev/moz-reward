import { londonDate, londonInstant } from "./time";

/**
 * The monthly recap (P3-12; PRODUCT §10 "Monthly recap"): on the 1st at 09:00 UK, a customer with at least one
 * visit in the previous UK calendar month gets their numbers for it. Pure: the job passes its clock and the
 * per-shop month aggregates in (plan `docs/plans/P3-12.md`, DECISIONS 6 Dec "P3-12"):
 *  - visits = `earn` ledger rows (one per approved visit, the Overview's definition, P2-07);
 *  - gold = net of `earn`, `bonus_*` and `reversal` rows in the month, floored at 0 per shop;
 *  - ingots = `main` rewards unlocked in the month;
 *  - favourite shop = most visits, ties by most gold, then shop name, then id (so a re-run picks the same one).
 * The month window is [1st 00:00 UK, next 1st 00:00 UK): 743 hours in March, 745 in October.
 */
export const RECAP_RUN_HOUR = 9;

export type RecapMonth = { month: string; from: Date; to: Date };

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function parseMonth(month: string): { year: number; index: number } {
  const m = MONTH_RE.exec(month);
  if (!m) throw new RangeError(`not a month (YYYY-MM): ${month}`);
  return { year: Number(m[1]), index: Number(m[2]) - 1 };
}

/** `YYYY-MM` of the month `delta` months after the given (year, 0-based month). */
const monthKey = (year: number, index: number, delta = 0): string => {
  const d = new Date(Date.UTC(year, index + delta, 1));
  return d.toISOString().slice(0, 7);
};

/** 00:00 UK on the 1st of `YYYY-MM`. */
const monthStart = (month: string): Date =>
  new Date(londonInstant(Date.parse(`${month}-01T00:00:00Z`)));

/** The UK calendar month `YYYY-MM` as an instant range [start, next start). */
export function recapMonthOf(month: string): RecapMonth {
  const { year, index } = parseMonth(month);
  return { month, from: monthStart(month), to: monthStart(monthKey(year, index, 1)) };
}

/** The month a recap run at `now` covers: the UK calendar month before the one `now` falls in. */
export function recapRunMonth(now: Date): RecapMonth {
  const { year, index } = parseMonth(londonDate(now).slice(0, 7));
  return recapMonthOf(monthKey(year, index, -1));
}

/**
 * The months whose recap Me shows at `now`, newest first: the UK month before this one (made on the 1st at 09:00)
 * and the one before it, so the last recap stays on Me until the new one is made (P3-12 step C).
 */
export function recapShownMonths(now: Date): [string, string] {
  const { year, index } = parseMonth(londonDate(now).slice(0, 7));
  return [monthKey(year, index, -1), monthKey(year, index, -2)];
}

/** When the recap for `month` is due: the 1st of the next month at 09:00 UK. */
export function recapDueAt(month: string): Date {
  const { year, index } = parseMonth(month);
  const next = monthKey(year, index, 1);
  return new Date(
    londonInstant(Date.parse(`${next}-01T${String(RECAP_RUN_HOUR).padStart(2, "0")}:00:00Z`)),
  );
}

/** One shop's numbers for the customer in the month (the job's aggregate query, one row per shop). */
export type RecapShopRow = {
  shopId: string;
  /** The shop's name when the recap is built: kept in the recap, so a shop closed later is still named. */
  shopName: string;
  visits: number;
  /** Net gold in the month at this shop; may be negative (a reversal of an earlier award), counted as 0. */
  gold: number;
  ingots: number;
};

export type Recap = {
  month: string;
  visits: number;
  gold: number;
  ingots: number;
  favouriteShopId: string;
  favouriteShopName: string;
};

function wholeCount(n: number, what: string): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${what} must be a whole number ≥ 0`);
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The shops visited in the month, favourite first: most visits, then most gold, then shop name, then id. The job
 * sends the recap's push from the first of these whose membership accepts marketing (DECISIONS 7 Dec "P3-12").
 */
export function rankVisitedShops(rows: readonly RecapShopRow[]): RecapShopRow[] {
  return rows
    .filter((r) => r.visits > 0)
    .sort(
      (a, b) =>
        b.visits - a.visits ||
        Math.max(b.gold, 0) - Math.max(a.gold, 0) ||
        byName(a.shopName, b.shopName) ||
        byName(a.shopId, b.shopId),
    );
}

/** The favourite shop: the first of `rankVisitedShops`. Null when no shop had a visit. */
export function pickFavourite(rows: readonly RecapShopRow[]): RecapShopRow | null {
  return rankVisitedShops(rows)[0] ?? null;
}

/** The customer's recap for `month`, or null when they had no visit in it (no recap, no push). */
export function buildRecap(month: string, rows: readonly RecapShopRow[]): Recap | null {
  parseMonth(month);
  for (const r of rows) {
    wholeCount(r.visits, "visits");
    wholeCount(r.ingots, "ingots");
    if (!Number.isSafeInteger(r.gold)) throw new RangeError("gold must be a whole number");
  }
  const favourite = pickFavourite(rows);
  if (!favourite) return null;
  return {
    month,
    visits: rows.reduce((n, r) => n + r.visits, 0),
    gold: rows.reduce((n, r) => n + Math.max(r.gold, 0), 0),
    ingots: rows.reduce((n, r) => n + r.ingots, 0),
    favouriteShopId: favourite.shopId,
    favouriteShopName: favourite.shopName,
  };
}
