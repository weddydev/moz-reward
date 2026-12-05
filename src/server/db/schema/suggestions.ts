/**
 * P3-10 Suggestions inbox (PRODUCT §10, §14; rules `src/lib/suggestions.ts`). Migration 0098 adds the guard, RLS,
 * column grants, the erasure trigger and the retention guard. The jobs (moz_worker) draft suggestions; the shop's team
 * reads them; only the owner sends, edits and sends, or skips one, through the service. A suggestion holds the draft
 * it was made with: a later template change doesn't touch it.
 */
import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  DEFAULT_WINBACK_DAYS,
  SUGGESTION_KINDS,
  SUGGESTION_LIMITS as L,
  SUGGESTION_STATUSES,
} from "@/lib/suggestions";
import { id, timestamps, tz } from "./_columns";
import { memberships, shops } from "./core";
import { offers } from "./offers";

const n = (v: number): string => String(v);

export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    membershipId: uuid()
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    kind: text({ enum: SUGGESTION_KINDS }).notNull(),
    /** Birthday: the birthday's date that year. Win-back: the London date of the last visit (or join). */
    cycle: date({ mode: "string" }).notNull(),
    status: text({ enum: SUGGESTION_STATUSES }).notNull().default("open"),
    title: text().notNull(),
    description: text().notNull(),
    terms: text(),
    validDays: smallint().notNull(),
    /** Birthday only: 00:00 UK the day after the birthday. */
    expiresAt: tz(),
    /** The private offer Send created. */
    offerId: uuid().references(() => offers.id, { onDelete: "set null" }),
    decidedAt: tz(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("suggestions_cycle_uq").on(t.shopId, t.membershipId, t.kind, t.cycle),
    index("suggestions_shop_status_idx").on(t.shopId, t.status, t.createdAt),
    index("suggestions_member_decided_idx").on(t.membershipId, t.kind, t.decidedAt),
    index("suggestions_created_idx").on(t.createdAt),
    check("suggestions_kind", sql`${t.kind} IN ('birthday', 'winback')`),
    check(
      "suggestions_status_shape",
      sql`${t.status} IN ('open', 'sent', 'skipped', 'not_sent', 'withdrawn', 'expired')
          AND (${t.status} = 'open') = (${t.decidedAt} IS NULL)
          AND (${t.offerId} IS NULL OR ${t.status} = 'sent')`,
    ),
    check("suggestions_expiry", sql`(${t.kind} = 'birthday') = (${t.expiresAt} IS NOT NULL)`),
    check(
      "suggestions_draft",
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(n(L.title))}
          AND char_length(${t.description}) BETWEEN 1 AND ${sql.raw(n(L.description))}
          AND (${t.terms} IS NULL OR char_length(${t.terms}) BETWEEN 1 AND ${sql.raw(n(L.terms))})
          AND ${t.validDays} BETWEEN ${sql.raw(n(L.minDays))} AND ${sql.raw(n(L.maxDays))}`,
    ),
  ],
);

/** A template's four columns are set together (null = the default template). */
const template = (
  title: unknown,
  description: unknown,
  terms: unknown,
  validDays: unknown,
): ReturnType<typeof sql> =>
  sql`(${title} IS NULL) = (${description} IS NULL) AND (${title} IS NULL) = (${validDays} IS NULL)
      AND (${terms} IS NULL OR ${title} IS NOT NULL)
      AND (${title} IS NULL OR char_length(${title}) BETWEEN 1 AND ${sql.raw(n(L.title))})
      AND (${description} IS NULL OR char_length(${description}) BETWEEN 1 AND ${sql.raw(n(L.description))})
      AND (${terms} IS NULL OR char_length(${terms}) BETWEEN 1 AND ${sql.raw(n(L.terms))})
      AND (${validDays} IS NULL OR ${validDays} BETWEEN ${sql.raw(n(L.minDays))} AND ${sql.raw(n(L.maxDays))})`;

/** The owner's Suggestions settings: the win-back threshold and a saved template per kind. */
export const suggestionSettings = pgTable(
  "suggestion_settings",
  {
    shopId: uuid()
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    winbackDays: smallint().notNull().default(DEFAULT_WINBACK_DAYS),
    birthdayTitle: text(),
    birthdayDescription: text(),
    birthdayTerms: text(),
    birthdayValidDays: smallint(),
    winbackTitle: text(),
    winbackDescription: text(),
    winbackTerms: text(),
    winbackValidDays: smallint(),
    ...timestamps(),
  },
  (t) => [
    check("suggestion_settings_winback_days", sql`${t.winbackDays} IN (30, 60, 90)`),
    check(
      "suggestion_settings_birthday_template",
      template(t.birthdayTitle, t.birthdayDescription, t.birthdayTerms, t.birthdayValidDays),
    ),
    check(
      "suggestion_settings_winback_template",
      template(t.winbackTitle, t.winbackDescription, t.winbackTerms, t.winbackValidDays),
    ),
  ],
);
