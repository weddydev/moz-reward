import "server-only";
import { getTableColumns } from "drizzle-orm";
import { z } from "zod";
import { assertLngLat, fromWkbHex } from "@/lib/geo";
import * as schema from "@/server/db/schema";
import { type Cell, type FreshKey, INSERT_ORDER, MOVE_PLAN, type MovedKey } from "./plan";
import { ImportRefused } from "./refusals";
import { type Row, UTC_TEXT } from "./transform";
import type { PgColumn } from "drizzle-orm/pg-core";

/**
 * TEMPORARY (T-34, removed after P6-01). Whether every value fits its column (fu-B-p601tool; plan §5, §7), from the
 * Drizzle schema: the archive is untrusted, and a cast that fails in Postgres (SQLSTATE class 22) quotes the value in
 * its message and its log, `terse` or not. What it says names the table, the column and the row's id only.
 */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const uuid = z.string().max(36).regex(UUID);

/** The row's own id, for a message; a row whose id isn't one has none. */
export function rowId(row: Row, not = ""): string {
  const id = ["id", "userId", "shopId"].find((c) => c !== not && uuid.safeParse(row[c]).success);
  return id ? ` (row ${String(row[id])})` : "";
}
export const badValue = (table: string, column: string, row: Row, why: string): ImportRefused =>
  new ImportRefused(`${table}.${column}: ${why}${rowId(row, column)}`);

const whole = (min: number, max: number) =>
  z
    .string()
    .max(12)
    .regex(/^-?\d+$/)
    .refine((v) => Number(v) >= min && Number(v) <= max);
const smallint = whole(-32_768, 32_767);
/** A day or a second that exists: `Date` moves 31 February on to March. */
const real = (iso: string): boolean => {
  const at = new Date(iso);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(iso.slice(0, 19));
};
const canParse = (fn: () => unknown): boolean => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};
const text = z.string().max(64 * 1024);
const BY_TYPE: Readonly<Record<string, z.ZodType>> = {
  text,
  uuid,
  boolean: z.enum(["true", "false"]),
  integer: whole(-2_147_483_648, 2_147_483_647),
  smallint,
  "smallint[]": text.regex(/^\{.*\}$/).refine((v) =>
    v
      .slice(1, -1)
      .split(",")
      .every((n) => v === "{}" || smallint.safeParse(n).success),
  ),
  "timestamp with time zone": z
    .string()
    .max(40)
    .regex(UTC_TEXT)
    .refine((v) => real(`${v.slice(0, 10)}T${v.slice(11, 19)}Z`)),
  date: z
    .string()
    .max(10)
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((v) => real(`${v}T00:00:00Z`)),
  time: z
    .string()
    .max(15)
    .regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?|24:00:00)$/),
  // A JSON null would arrive as SQL NULL; the escaped NUL character has no place in jsonb.
  jsonb: text.refine((v) =>
    canParse(() => {
      const parsed: unknown = JSON.parse(v);
      if (parsed === null || JSON.stringify(parsed).includes("\\u0000")) throw new Error("no");
    }),
  ),
  "geography(Point,4326)": text.refine((v) =>
    canParse(() => {
      assertLngLat(fromWkbHex(v));
    }),
  ),
};

type Check = { readonly type: z.ZodType; readonly required: boolean };
function checkOf(table: string, name: string, column: PgColumn): Check {
  const sqlType = column.getSQLType();
  const type =
    column.columnType === "PgEnumColumn" ? z.enum(column.enumValues ?? []) : BY_TYPE[sqlType];
  if (!type) throw new Error(`${table}.${name}: no check for the type ${sqlType}`);
  return { type, required: column.notNull };
}
const CHECKS = new Map<string, ReadonlyMap<string, Check>>(
  INSERT_ORDER.map((table) => [
    table,
    new Map(
      Object.entries(getTableColumns(schema[table])).flatMap(([c, column]) => {
        const { omit, sql }: Cell = (MOVE_PLAN[table].columns as Record<string, Cell>)[c] ?? {};
        return omit || sql ? [] : [[c, checkOf(table, c, column as PgColumn)] as const];
      }),
    ),
  ]),
);

/** Throws on the first value that Postgres would refuse for its type, or a missing one. */
export function checkValues(table: MovedKey | FreshKey, row: Row): void {
  for (const [column, value] of Object.entries(row)) {
    const check = CHECKS.get(table)?.get(column);
    if (!check) throw badValue(table, column, row, "not a column");
    if (value === null) {
      if (check.required) throw badValue(table, column, row, "empty");
    } else if (value.includes("\u0000") || !check.type.safeParse(value).success)
      throw badValue(table, column, row, "not a value of its type");
  }
}
