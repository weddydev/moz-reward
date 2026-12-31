/**
 * The owner's customer list CSV (P2-03, PRODUCT §14; COMPLIANCE §2; DECISIONS 29 Nov). Only these columns, in this
 * order: no phone, member ID, email, marketing opt-in, birth year or 18+ flag. Every cell goes through the formula
 * guard (`csvRow`); the file starts with a BOM and rows end with CRLF (RFC 4180). Dates are UK style, on
 * the shop's own calendar (DI-03).
 */
import { CSV_BOM, csvRow } from "./csv";
import { formatDate } from "./format-date";
import { type Currency, CURRENCY_INFO } from "./money";
import { LONDON_TZ } from "./time";

/** Exports per shop per 24 hours (a failed one counts too: the dialog says so, fix-qa-1212 M5). */
export const EXPORTS_PER_DAY = 5;

/** What the owner is told at the limit: before the authenticator code is asked for, and by the server (P4-10, L129). */
export const EXPORT_LIMIT_MESSAGE = `You can export the customer list ${String(EXPORTS_PER_DAY)} times a day. Please try again tomorrow.`;

export const CUSTOMER_EXPORT_HEADER = [
  "Name",
  "Joined",
  "Visits",
  "Last visit",
  "Total spend (£)",
  "Birthday",
] as const;

export type CustomerExportRow = {
  name: string | null;
  joinedAt: Date;
  visits: number;
  lastVisitAt: Date | null;
  totalSpendPence: number;
  birthdayDay: number | null;
  birthdayMonth: number | null;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `7 Nov` (no year: the year of birth is never stored or exported). */
export function formatBirthday(day: number | null, month: number | null): string {
  if (day === null || month === null) return "";
  const name = MONTHS[month - 1];
  return name ? `${String(day)} ${name}` : "";
}

/** Pounds with two decimals and no symbol (the header says £), so spreadsheets read it as a number. */
export function formatPounds(pence: number): string {
  const p = Math.max(0, Math.trunc(pence));
  return `${String(Math.floor(p / 100))}.${String(p % 100).padStart(2, "0")}`;
}

/** `country`: the shop's; the UK when it isn't given. */
export function customerExportLine(row: CustomerExportRow, country?: string): string {
  return csvRow([
    row.name ?? "",
    formatDate(row.joinedAt, country),
    String(row.visits),
    row.lastVisitAt ? formatDate(row.lastVisitAt, country) : "",
    formatPounds(row.totalSpendPence),
    formatBirthday(row.birthdayDay, row.birthdayMonth),
  ]);
}

/** The first bytes of the file: the BOM and the header row, whose spend column names the shop's currency (DI-03). */
export const customerExportHead = (currency: Currency = "GBP"): string =>
  `${CSV_BOM}${csvRow(CUSTOMER_EXPORT_HEADER.map((h) => h.replace("£", CURRENCY_INFO[currency].sign)))}`;

/** `customers-2026-11-29.csv`: the download's file name (the export's request date, UK time). */
export function customerExportFileName(requestedAt: Date): string {
  const d = new Intl.DateTimeFormat("en-CA", {
    timeZone: LONDON_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(requestedAt);
  return `customers-${d}.csv`;
}
