/**
 * CSV writing for exports (P2-03 customer list; SECURITY §4). Every cell is text: a cell whose first character
 * is a formula trigger (`= + - @`, tab or carriage return) gets a leading apostrophe so Excel, Sheets and
 * LibreOffice show it as text instead of running it. Then RFC 4180 quoting. Rows end with CRLF.
 */

/** UTF-8 byte-order mark: Excel otherwise reads non-Latin names as mojibake. */
export const CSV_BOM = String.fromCharCode(0xfeff);

const FORMULA_START = new Set(["=", "+", "-", "@", "\t", "\r"]);

export function neutraliseCell(value: string): string {
  const first = value.charAt(0);
  return first && FORMULA_START.has(first) ? `'${value}` : value;
}

export function csvCell(value: string | null | undefined): string {
  const safe = neutraliseCell(value ?? "");
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvRow(values: ReadonlyArray<string | null | undefined>): string {
  return `${values.map(csvCell).join(",")}\r\n`;
}
