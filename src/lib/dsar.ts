/**
 * DSAR export rules (P2-13 step C, PRODUCT §17, COMPLIANCE §2.7; plan docs/phases/P2-13-plan.md §5 [5][6]). Pure:
 * the column ban every source is checked against, the redaction of other people's data inside a fraud flag, and
 * the CSV and file names of the zip. The sources themselves live in `src/server/services/dsar-sources.ts`.
 */
import { CSV_BOM, csvRow } from "./csv";
import { LONDON_TZ } from "./time";

/**
 * Column names an export never carries, whatever the table: secrets, tokens, hashes, ciphertexts, storage keys and
 * key ids. A source decrypts the phone itself and names it `phone`.
 */
const BANNED_EXACT = new Set([
  "token",
  "secret",
  "password",
  "access_token",
  "refresh_token",
  "id_token",
  "backup_codes",
  // P3-07 (MUST 5): a push subscription's endpoint works like a bearer token for the device; its keys encrypt to it.
  "endpoint",
  "p256dh",
  "auth",
  "keys",
]);
const BANNED_SUFFIX = ["_hash", "_enc", "_key", "_key_id", "_token", "_secret"];

export function bannedColumn(name: string): boolean {
  const n = name.toLowerCase();
  return BANNED_EXACT.has(n) || BANNED_SUFFIX.some((s) => n.endsWith(s));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORD = /^[a-z0-9+_ -]{1,40}$/i;

/**
 * A closed fraud flag's details as the customer sees them [6]: only the rule's own numbers and short words
 * (`signal`, `matches`); any key naming an id, any uuid-looking value and anything else (an IP, nested data, long
 * text) is dropped, so no other person or record is identified.
 */
export function redactFraudDetails(details: unknown): Record<string, string | number> {
  if (!details || typeof details !== "object" || Array.isArray(details)) return {};
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    if (/id$|ids$|_id/i.test(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (
      typeof value === "string" &&
      !UUID.test(value) &&
      WORD.test(value) &&
      !/\d+\.\d+\.\d+/.test(value)
    )
      out[key] = value;
  }
  return out;
}

/** One value as CSV text: ISO dates, JSON for objects, empty for null. */
export function dsarCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    return String(value);
  return "";
}

/** One category's CSV: BOM, the header, then one formula-guarded row per record (src/lib/csv.ts). */
export function dsarCsv(
  columns: readonly string[],
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): string {
  const parts = [CSV_BOM, csvRow(columns)];
  for (const row of rows) parts.push(csvRow(columns.map((c) => dsarCellText(row[c]))));
  return parts.join("");
}

/** An export's file (and its emailed link) is kept this many days after it is ready (plan §5 [10]). */
export const DSAR_FILE_DAYS = 7;
/** The public page the emailed link opens; the request id and token ride in the fragment (never sent). */
export const DSAR_DOWNLOAD_PATH = "/my-data/download";

/** The zip's download name: the UK date it was made. */
export function dsarFileName(madeAt: Date): string {
  const d = new Intl.DateTimeFormat("en-CA", {
    timeZone: LONDON_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(madeAt);
  return `moz-rewards-my-data-${d}.zip`;
}
