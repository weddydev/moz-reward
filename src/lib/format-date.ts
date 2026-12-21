/**
 * Customer-facing dates (CLAUDE.md §5): `7 Nov 2026`, 24-hour times, always UK time (or, given a shop's country, that
 * shop's own time, DI-03), never the device's, so server and browser agree. Month names come from a fixed list because ICU versions differ ("Sep" vs "Sept").
 */
import { LONDON_TZ, shopWall } from "./time";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: LONDON_TZ,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function londonParts(date: Date): Record<"year" | "month" | "day" | "hour" | "minute", string> {
  const out = { year: "", month: "", day: "", hour: "", minute: "" };
  for (const part of PARTS.formatToParts(date)) {
    if (part.type in out) out[part.type as keyof typeof out] = part.value;
  }
  return out;
}

/** The date's parts on the shop's clock (DI-03): UK time unless the shop's country says otherwise. */
function partsOf(date: Date, country: string | undefined): ReturnType<typeof londonParts> {
  if (country === undefined || country === "GB") return londonParts(date);
  const iso = new Date(shopWall(date.getTime(), country)).toISOString();
  return {
    year: iso.slice(0, 4),
    month: iso.slice(5, 7),
    day: iso.slice(8, 10),
    hour: iso.slice(11, 13),
    minute: iso.slice(14, 16),
  };
}

export function formatDate(date: Date, country?: string): string {
  const p = partsOf(date, country);
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1] ?? ""} ${p.year}`;
}

/** A UK calendar day `YYYY-MM-DD` as `7 Nov 2026` (a plan's expiry, P2-10). Noon UTC is the same day in London. */
export function formatIsoDay(isoDate: string): string {
  return formatDate(new Date(`${isoDate}T12:00:00Z`));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const isoParts = (isoDate: string): { d: number; m: string; w: string } => {
  const at = new Date(`${isoDate}T12:00:00Z`);
  return {
    d: at.getUTCDate(),
    m: MONTHS[at.getUTCMonth()] ?? "",
    w: WEEKDAYS[at.getUTCDay()] ?? "",
  };
};
/** A UK calendar day `YYYY-MM-DD` as `7 Nov` (a chart's axis, P2-16). */
export function formatIsoDayMonth(isoDate: string): string {
  const p = isoParts(isoDate);
  return `${String(p.d)} ${p.m}`;
}
/** A UK calendar day `YYYY-MM-DD` as its weekday, `Sat` (the Overview chart's axis, P2-16). */
export function formatIsoWeekday(isoDate: string): string {
  return isoParts(isoDate).w;
}
/** A UK calendar day `YYYY-MM-DD` as `Sat 7 Nov` (a chart bar's title, P2-16). */
export function formatIsoWeekdayDay(isoDate: string): string {
  const p = isoParts(isoDate);
  return `${p.w} ${String(p.d)} ${p.m}`;
}

/** `Nov 2026` (UK time): the member card's "since" line (P1-14). */
export function formatMonthYear(date: Date): string {
  const p = londonParts(date);
  return `${MONTHS[Number(p.month) - 1] ?? ""} ${p.year}`;
}

export function formatDateTime(date: Date, country?: string): string {
  const p = partsOf(date, country);
  return `${formatDate(date, country)}, ${p.hour}:${p.minute}`;
}

/** The time of day, 24-hour (`14:05`): UK time, or the shop's own (DI-03). */
export function formatTime(date: Date, country?: string): string {
  const p = partsOf(date, country);
  return `${p.hour}:${p.minute}`;
}

/** The UK calendar day as `YYYY-MM-DD` (daily counters and caps reset at UK midnight, across BST). */
export function londonDay(date: Date): string {
  const p = londonParts(date);
  return `${p.year}-${p.month.padStart(2, "0")}-${p.day.padStart(2, "0")}`;
}
