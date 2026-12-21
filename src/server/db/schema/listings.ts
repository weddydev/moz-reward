/**
 * P4-01 marketplace listings (PRODUCT §13; plan `docs/phases/P4-01-plan.md` §1 and §9, which overrides §1). The
 * migration adds what Drizzle can't express: `listings_guard` (insert defaults and allowed transitions, §9 MUST
 * 3), the 3-active trigger (definer, advisory lock), the photo guard, `app_blocked_between`, RLS for moz_app and
 * the read definers for moz_rls, and the column REVOKE on the sealed phone (§9 MUST 8).
 *
 * A listing counts towards the seller's 3 while `status IN ('pending_review','active') AND expires_at > now()`.
 * `ended_at` (sold, ended, removed) drives the 30-day purge. The phone is sealed with the field key ring
 * (`contact_phone_enc` + `contact_phone_key_id`, both or neither) and never read by moz_app.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { AREA_MAX } from "@/lib/marketplace/area";
import {
  BUSINESS_ADDRESS_MAX,
  BUSINESS_NAME_MAX,
  DESCRIPTION_MAX,
  LISTING_PHOTOS_MAX,
  LISTING_STATUSES,
  SELLER_TYPES,
  TITLE_MAX,
} from "@/lib/marketplace/listing-fields";
import { CURRENCIES, type Currency, LISTING_PRICE_MAX } from "@/lib/money";
import { geographyPoint, id, timestamps, tz } from "./_columns";
import { users } from "./auth";
import { uploads } from "./core";

/**
 * One row per customer who has started selling (the service creates it before their first listing). `seller_code`
 * addresses the public seller profile, so no internal id appears in a URL (plan §9 MUST 7): 12 lower-case
 * Crockford base32 characters, 60 random bits. `listings_posted` counts every listing ever created (deletes and the
 * purge don't lower it): the first 3 are pre-moderated (§9 MUST 3). Only `listing_admit` (definer) raises it.
 * DECISIONS 10 Dec: a table of its own rather than columns on `customer_profiles` (no index build on a live table).
 */
export const marketplaceSellers = pgTable(
  "marketplace_sellers",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    sellerCode: text().notNull(),
    listingsPosted: integer().notNull().default(0),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("marketplace_sellers_code_uq").on(t.sellerCode),
    check("marketplace_sellers_code_shape", sql`${t.sellerCode} ~ '^[0-9a-hjkmnp-tv-z]{12}$'`),
    check("marketplace_sellers_posted", sql`${t.listingsPosted} >= 0`),
  ],
);

export const listingStatus = pgEnum("listing_status", LISTING_STATUSES);
export const listingSellerType = pgEnum("listing_seller_type", SELLER_TYPES);

export const listings = pgTable(
  "listings",
  {
    id: id(),
    sellerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: listingStatus().notNull(),
    title: text().notNull(),
    description: text().notNull(),
    /** In minor units of `currency` (pence, halalas, paise, paisa). */
    pricePence: integer().notNull(),
    /** DI-03: chosen when the listing is created and never changed (moz_app has no UPDATE on it). */
    currency: text().$type<Currency>().notNull().default("GBP"),
    /** A slug from the `marketplace_categories` content setting (checked by the service on create/edit). */
    category: text().notNull(),
    /** What the seller typed, normalised: a town or a postcode district (never a full postcode). */
    areaLabel: text().notNull(),
    /** The outward code when the area is a district (upper-case), else null. */
    areaDistrict: text(),
    /** The district's centroid (never a buyer's location); null for a town: never in near-me results. */
    areaPoint: geographyPoint(),
    sellerType: listingSellerType().notNull(),
    businessName: text(),
    businessAddress: text(),
    contactPhoneEnc: text(),
    /** Id of the data key that sealed `contact_phone_enc` (rotation, `pnpm keys:reencrypt`). */
    contactPhoneKeyId: text(),
    /**
     * P4-03: the seller hid their number; `listing_reveal` then answers `hidden`. A toggle on an open listing changes
     * nothing else and keeps the version (`listings_guard`, plan D8). Not secret: the listing page says so.
     */
    contactPhoneHidden: boolean().notNull().default(false),
    /**
     * P4-04: the matcher's hits on the title and description (sorted unique terms, `src/lib/moderation/matcher.ts`),
     * set by the service on create and on every text edit. Non-empty holds the listing in `pending_review`
     * (`listings_guard`); the web role never clears it, only `moderation_decide`'s approval does (plan §2, C-212).
     */
    heldTerms: text().array(),
    expiresAt: tz().notNull(),
    endedAt: tz(),
    /** Optimistic lock: an edit names the version it read (stale → CONFLICT). */
    version: integer().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    index("listings_seller_idx").on(t.sellerId, t.createdAt),
    index("listings_active_feed_idx")
      .on(t.createdAt.desc(), t.id.desc())
      .where(sql`${t.status} = 'active'`),
    index("listings_category_feed_idx")
      .on(t.category, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.status} = 'active'`),
    index("listings_area_point_idx")
      .using("gist", t.areaPoint)
      .where(sql`${t.status} = 'active' AND ${t.areaPoint} IS NOT NULL`),
    index("listings_text_trgm_idx").using(
      "gin",
      sql`(${t.title} || ' ' || ${t.description}) gin_trgm_ops`,
    ),
    index("listings_retention_idx").on(sql`coalesce(${t.endedAt}, ${t.expiresAt})`),
    check(
      "listings_text_lengths",
      sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(TITLE_MAX))}
          AND char_length(${t.description}) BETWEEN 1 AND ${sql.raw(String(DESCRIPTION_MAX))}`,
    ),
    check(
      "listings_currency",
      sql`${t.currency} IN (${sql.raw(CURRENCIES.map((c) => `'${c}'`).join(", "))})`,
    ),
    check(
      "listings_price",
      sql`${t.pricePence} BETWEEN 0 AND CASE ${t.currency} ${sql.raw(
        CURRENCIES.filter((c) => c !== "GBP")
          .map((c) => `WHEN '${c}' THEN ${String(LISTING_PRICE_MAX[c])}`)
          .join(" "),
      )} ELSE ${sql.raw(String(LISTING_PRICE_MAX.GBP))} END`,
    ),
    check("listings_category_slug", sql`${t.category} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check(
      "listings_area",
      sql`char_length(${t.areaLabel}) BETWEEN 2 AND ${sql.raw(String(AREA_MAX))}
          AND (${t.areaDistrict} IS NULL OR ${t.areaDistrict} ~ '^[A-Z]{1,2}[0-9][A-Z0-9]?$')
          AND (${t.areaPoint} IS NULL OR ${t.areaDistrict} IS NOT NULL)`,
    ),
    check(
      "listings_business",
      sql`CASE ${t.sellerType}::text
            WHEN 'business' THEN char_length(${t.businessName}) BETWEEN 1 AND ${sql.raw(String(BUSINESS_NAME_MAX))}
              AND char_length(${t.businessAddress}) BETWEEN 1 AND ${sql.raw(String(BUSINESS_ADDRESS_MAX))}
            ELSE ${t.businessName} IS NULL AND ${t.businessAddress} IS NULL END`,
    ),
    check(
      "listings_phone_sealed",
      sql`(${t.contactPhoneEnc} IS NULL) = (${t.contactPhoneKeyId} IS NULL)`,
    ),
    check(
      "listings_end_shape",
      sql`(${t.status}::text IN ('pending_review', 'active')) = (${t.endedAt} IS NULL)`,
    ),
    check("listings_version", sql`${t.version} >= 1`),
  ],
);

/**
 * Up to 5 photos per listing, in order. The upload must be the seller's own ready `listing` upload: the photo
 * guard trigger checks it, and `uploads_guard` keeps `owner_user_id` immutable (DECISIONS 10 Dec: in place of
 * the composite FK, whose unique index on `uploads` would have to be built CONCURRENTLY after the FK).
 */
export const listingPhotos = pgTable(
  "listing_photos",
  {
    listingId: uuid()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    uploadId: uuid()
      .notNull()
      .unique()
      .references(() => uploads.id, { onDelete: "restrict" }),
    position: smallint().notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.listingId, t.position] }),
    check(
      "listing_photos_position",
      sql`${t.position} BETWEEN 0 AND ${sql.raw(String(LISTING_PHOTOS_MAX - 1))}`,
    ),
  ],
);

/**
 * Who revealed a seller's number, and when (P4-03; written only by the `listing_reveal` definer, owner moz_reveal).
 * One row per buyer, listing and London day (`reveal_day`): a same-day repeat is free (plan D1) and the definer's
 * second count of the 20-a-day limit counts these rows. C-215: `listing_id` is a plain pseudonymous reference (no
 * foreign key), so a log outlives the listing's 30-day purge and the seller's erasure for its own 12 months; the
 * row holds ids, the day and the time only (§9 MUST 4). moz_app has no grant on it (§9 MUST 3).
 */
export const listingReveals = pgTable(
  "listing_reveals",
  {
    id: id(),
    listingId: uuid().notNull(),
    viewerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The listing's seller at the time of the reveal (snapshot: the seller-side DSAR and later moderation reads). */
    sellerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The London date of `created_at` (set by the definer): the daily limit's day. */
    revealDay: date({ mode: "string" }).notNull(),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    index("listing_reveals_listing_idx").on(t.listingId, t.createdAt),
    index("listing_reveals_viewer_idx").on(t.viewerId, t.createdAt),
    // P4-01 step F: the 12-month retention rule's scan (drizzle/concurrent/0125).
    index("listing_reveals_created_idx").on(t.createdAt),
    // P4-03 (drizzle/concurrent/0126_…): one row per buyer, day and listing, which also serves the daily count
    // (§9 SHOULD 5); the seller-side DSAR source.
    uniqueIndex("listing_reveals_viewer_day_uq").on(t.viewerId, t.revealDay, t.listingId),
    index("listing_reveals_seller_idx").on(t.sellerId, t.createdAt),
    check("listing_reveals_not_own", sql`${t.viewerId} <> ${t.sellerId}`),
  ],
);

/**
 * A customer's own blocks (separate from admin `account_blocks`); hides listings both ways. ≤ 500 per user.
 * `app_blocked_between(a, b)` (0122, caller rule 0130) answers only when one side is the signed-in user
 * (`app_user_id()`): with nobody signed in (a worker, an admin action, a system job) it answers false, so such a caller
 * would silently skip blocks. A new non-customer caller queries `user_blocks` itself (P4-A close re-review L4).
 */
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: tz().defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("user_blocks_blocked_idx").on(t.blockedId, t.blockerId),
    check("user_blocks_not_self", sql`${t.blockerId} <> ${t.blockedId}`),
  ],
);
