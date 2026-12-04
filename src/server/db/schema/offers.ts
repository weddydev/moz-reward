/**
 * P3-04 offers and the Daily Drop (PRODUCT §8; plan `docs/phases/P3-04-plan.md` §1; DECISIONS 4 Dec "P3-04
 * design"). Migration 0065 adds what Drizzle can't express: the IMMUTABLE London wrappers the generated
 * `local_date` uses, the guard trigger (transitions, locked fields, the banner is this shop's ready
 * `offer_banner` upload), RLS (team + admin view-as read; owner or staff with `can_manage_offers` write) and the
 * column grants. No customer data lives here (created_by is set null on erasure).
 *
 * A Drop's `local_date` is the UK date of its start (its publish instant); at most one published Drop (live,
 * ended or removed) per shop per UK date, by a partial unique index. `ends_at` is exclusive.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  OFFER_KINDS,
  OFFER_LIMITS,
  OFFER_SEGMENTS,
  OFFER_STATUSES,
  STORED_OFFER_AUDIENCES,
} from "@/lib/offers/rules";
import { id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { shops, uploads } from "./core";

export const offerKind = pgEnum("offer_kind", OFFER_KINDS);
export const offerStatus = pgEnum("offer_status", OFFER_STATUSES);
export const offerAudience = pgEnum("offer_audience", STORED_OFFER_AUDIENCES);

const segments = OFFER_SEGMENTS.map((s) => `'${s}'`).join(", ");
const L = OFFER_LIMITS;

export const offers = pgTable(
  "offers",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    kind: offerKind().notNull(),
    status: offerStatus().notNull().default("draft"),
    title: text().notNull(),
    description: text().notNull(),
    terms: text(),
    /** This shop's `offer_banner` upload, `ready` (guard); a Re-post shares its source's banner. Null in a draft. */
    bannerUploadId: uuid(),
    /** Null in a draft = "start when published". */
    startsAt: tz(),
    /** Exclusive. A Drop's is the next London midnight after its start (CHECK). */
    endsAt: tz(),
    /** The UK date of `starts_at` (`offer_local_date`, IMMUTABLE): the one-Drop-per-day key. */
    localDate: date({ mode: "string" }).generatedAlwaysAs(sql`offer_local_date(starts_at)`),
    audience: offerAudience().notNull().default("all"),
    audienceSegment: text(),
    ageRestricted: boolean().notNull().default(false),
    claimsPerCustomer: integer().notNull().default(1),
    stockLimit: integer(),
    /** Claims made (P3-06 maintains it); stock can never drop below it. */
    claimedCount: integer().notNull().default(0),
    /** Announce to members (P3-08's capped path sends it; the switch is hidden until then). */
    notify: boolean().notNull().default(false),
    /** End early: when the shop stopped it (status `ended`). Natural expiry stores nothing. */
    endedAt: tz(),
    /** P3-06 admin removal. */
    removedAt: tz(),
    removedReason: text(),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    // Composite key: a banner of one shop can never be another's (as the logo, cover and reward image, 0044/0047).
    foreignKey({
      name: "offers_banner_upload_fk",
      columns: [t.bannerUploadId, t.shopId],
      foreignColumns: [uploads.id, uploads.shopId],
    }),
    uniqueIndex("offers_daily_drop_day_uq")
      .on(t.shopId, t.localDate)
      .where(sql`${t.kind} = 'daily_drop' AND ${t.status} <> 'draft'`),
    index("offers_shop_status_ends_idx").on(t.shopId, t.status, t.endsAt),
    index("offers_banner_upload_idx").on(t.bannerUploadId),
    index("offers_created_by_idx").on(t.createdBy),
    // P3-05 feed order (keyset) and title search; both built CONCURRENTLY (drizzle/concurrent/0067_…).
    index("offers_live_starts_idx")
      .on(t.startsAt.desc(), t.id.desc())
      .where(sql`${t.status} = 'live'`),
    index("offers_title_trgm_idx").using("gin", t.title.op("gin_trgm_ops")),
    check(
      "offers_text_lengths",
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(L.title))}
          AND char_length(${t.description}) BETWEEN 1 AND ${sql.raw(String(L.description))}
          AND (${t.terms} IS NULL OR char_length(${t.terms}) BETWEEN 1 AND ${sql.raw(String(L.terms))})`,
    ),
    check(
      "offers_claims_per_customer",
      sql`${t.claimsPerCustomer} BETWEEN 1 AND ${sql.raw(String(L.claimsMax))}`,
    ),
    check(
      "offers_stock",
      sql`${t.claimedCount} >= 0 AND (${t.stockLimit} IS NULL
          OR (${t.stockLimit} BETWEEN 1 AND ${sql.raw(String(L.stockMax))} AND ${t.stockLimit} >= ${t.claimedCount}))`,
    ),
    check(
      "offers_published_complete",
      sql`${t.status} = 'draft'
          OR (${t.startsAt} IS NOT NULL AND ${t.endsAt} IS NOT NULL
              AND (${t.bannerUploadId} IS NOT NULL OR ${t.audience}::text = 'private'))`,
    ),
    check(
      "offers_private_not_drop",
      sql`${t.kind} <> 'daily_drop' OR ${t.audience}::text <> 'private'`,
    ),
    check(
      "offers_window",
      sql`${t.startsAt} IS NULL OR ${t.endsAt} IS NULL
          OR (${t.endsAt} > ${t.startsAt} AND ${t.endsAt} <= ${t.startsAt} + interval '31 days')`,
    ),
    check(
      "offers_drop_day",
      sql`${t.kind} <> 'daily_drop' OR ${t.startsAt} IS NULL
          OR ${t.endsAt} = offer_local_date_end(${t.startsAt})`,
    ),
    check(
      "offers_audience_segment",
      sql`(${t.audience} = 'segment') = (${t.audienceSegment} IS NOT NULL)
          AND (${t.audienceSegment} IS NULL OR ${t.audienceSegment} IN (${sql.raw(segments)}))`,
    ),
    check(
      "offers_end_shape",
      sql`CASE ${t.status}
            WHEN 'ended' THEN ${t.endedAt} IS NOT NULL AND ${t.removedAt} IS NULL
            WHEN 'removed' THEN ${t.removedAt} IS NOT NULL
            ELSE ${t.endedAt} IS NULL AND ${t.removedAt} IS NULL END
          AND (${t.removedReason} IS NULL OR ${t.removedAt} IS NOT NULL)`,
    ),
  ],
);
