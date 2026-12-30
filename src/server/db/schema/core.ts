/**
 * P0 domain tables: customer profiles, shops, staff, admin team, memberships, audit log, feature flags.
 * Data model: docs/ARCHITECTURE.md §4. Later phases add their tables in sibling files.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { MemberId, ShopCode, ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import type { QuickPick } from "@/lib/requests";
import {
  MAX_UPLOAD_BYTES,
  UPLOAD_CONTENT_TYPES,
  UPLOAD_PURPOSES,
  UPLOAD_STATUSES,
  type UploadVariant,
} from "@/lib/uploads";
import { geographyPoint, id, timestamps, tz } from "./_columns";
import { users } from "./auth";

export const shopStatus = pgEnum("shop_status", [
  "pending",
  "active",
  "expiring",
  "grace",
  "restricted",
  "suspended",
  "closed",
]);
export const shopStaffRole = pgEnum("shop_staff_role", ["owner", "staff"]);
export const adminRole = pgEnum("admin_role", ["owner", "support", "moderator", "finance"]);

/**
 * Customer-side profile (1:1 with users). Phone stored encrypted (`phone_enc` sealed under `phone_key_id`,
 * src/server/security/field-crypto.ts) + HMAC blind index (`phone_hash`, never unique: no "number in use"
 * oracle). Guard trigger 0020: member_id, user_id, created_at and age_declared_at never change, and a
 * customer can't set the 18+ columns.
 */
export const customerProfiles = pgTable(
  "customer_profiles",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    fullName: text().notNull(),
    phoneEnc: text(),
    /** Id of the data key that sealed `phone_enc` (rotation, `pnpm keys:reencrypt`). */
    phoneKeyId: text(),
    phoneHash: text(),
    birthdayDay: smallint(),
    birthdayMonth: smallint(),
    memberId: text().$type<MemberId>().notNull().unique(),
    /** null = no choice yet (sounds are on by default, DESIGN §9). */
    soundOn: boolean(),
    /** null = follow the system setting (prefers-reduced-motion). */
    reduceMotion: boolean(),
    isAdultConfirmed: boolean().notNull().default(false),
    adultConfirmedAt: tz(),
    /** When the "I am 13 or over" box was ticked (COMPLIANCE §7); set once, on profile creation (P1-04). */
    ageDeclaredAt: tz(),
    /** IC-4 (0164): the Terms of Use version agreed at joining and when; null = never asked. A newer one replaces it. */
    termsVersion: text(),
    termsAgreedAt: tz(),
    /**
     * P2-03: when the customer's data was erased (set by P2-13's erasure, which anonymises the row and keeps it).
     * Set = "Former member" everywhere a shop sees them: no name, member ID or phone (definers 0040).
     */
    erasedAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("customer_profiles_phone_hash_idx").on(t.phoneHash),
    // P2-03: the Customers name search (escaped ILIKE '%…%') and the erased members the segments leave out; both
    // built CONCURRENTLY (drizzle/concurrent/0040_…).
    index("customer_profiles_full_name_trgm_idx").using("gin", t.fullName.op("gin_trgm_ops")),
    // P4-10 (FOLLOWUPS L131): the shop Customers search on the folded name (moz_fold: NFKC, unaccent, lower; 0138),
    // built CONCURRENTLY (drizzle/concurrent/0138_…). The admin search folds
    // too (P5-14) but reads under RLS, where no trigram index can serve it: the plain index above has no reader left and
    // goes in a later contract migration.
    index("customer_profiles_full_name_fold_trgm_idx").using(
      "gin",
      sql`public.moz_fold(${t.fullName}) gin_trgm_ops`,
    ),
    index("customer_profiles_erased_idx")
      .on(t.userId)
      .where(sql`${t.erasedAt} IS NOT NULL`),
    check(
      "customer_profiles_phone_sealed",
      sql`(${t.phoneEnc} IS NULL) = (${t.phoneKeyId} IS NULL) AND (${t.phoneEnc} IS NULL) = (${t.phoneHash} IS NULL)`,
    ),
    check(
      "customer_profiles_terms_pair",
      sql`(${t.termsVersion} IS NULL) = (${t.termsAgreedAt} IS NULL) AND char_length(${t.termsVersion}) BETWEEN 1 AND 32`,
    ),
    check("customer_profiles_full_name_length", sql`char_length(${t.fullName}) BETWEEN 1 AND 80`),
    check("customer_profiles_member_id_format", sql`${t.memberId} ~ '^[2-9A-HJKMNP-TV-Z]{6}$'`),
    check(
      "customer_profiles_birthday_valid",
      sql`(${t.birthdayDay} IS NULL AND ${t.birthdayMonth} IS NULL) OR (${t.birthdayDay} BETWEEN 1 AND 31 AND ${t.birthdayMonth} BETWEEN 1 AND 12)`,
    ),
  ],
);

export const shops = pgTable(
  "shops",
  {
    id: id().$type<ShopId>(),
    slug: text().notNull().unique(),
    shopCode: text().$type<ShopCode>().notNull().unique(),
    name: text().notNull(),
    tradingName: text(),
    category: text().notNull(),
    description: text(),
    addressLine1: text(),
    addressLine2: text(),
    town: text(),
    postcode: text(),
    /** DI-01: the shop's country (src/lib/countries.ts); set at approval only, never by the shop's team. */
    country: text().$type<CountryCode>().notNull().default("GB"),
    location: geographyPoint(),
    googlePlaceId: text(),
    phone: text(),
    /** The live logo/cover's URL (largest WebP on the CDN, or a demo path); the job writes it with the id (P2-05). */
    logoUrl: text(),
    coverUrl: text(),
    /** P2-05: the upload behind `logoUrl`/`coverUrl` (its variants carry every size and format). */
    logoUploadId: uuid(),
    coverUploadId: uuid(),
    vatNumber: text(),
    status: shopStatus().notNull().default("pending"),
    /** When the shop last became `closed` (set by trigger, 0034): rewards still redeem for 30 days (PRODUCT §15). */
    closedAt: tz(),
    /**
     * P2-12: when the daily archive job finished with a closed shop (its 30 redeem days over, its receipt PDFs,
     * receipt rows and uploads removed). Written only by the worker (`shops_status_guard`, 0059); the landing page
     * then says not found.
     */
    archivedAt: tz(),
    /**
     * Item quick-picks on the approve form (P2-02; the owner edits them in Settings, P2-05): `[{ label,
     * pricePence }]`, at most QUICK_PICKS.max. The shape is checked by the writing action; the CHECK bounds it.
     */
    quickPicks: jsonb().$type<QuickPick[]>().notNull().default([]),
    /**
     * fix-qa-1212 Visitor 3: the shop's social links, `{ instagram?, facebook?, tiktok?, whatsapp?, x?, website? }`, each
     * a canonical https link on that network's own host (`src/lib/social-links.ts` writes and re-checks them on
     * read). The owner edits them in Settings; the landing page shows the icons. The CHECK bounds shape and size.
     */
    socialLinks: jsonb().$type<Record<string, string>>().notNull().default({}),
    /**
     * P2-05 notification preferences (PRODUCT §14), per shop: which events push to the shop's team (P3-07 sends;
     * the in-app badge and inbox always show). `weeklyEmail`: the Monday owner email (P3-12, PRODUCT §10).
     */
    notifyRequests: boolean().notNull().default(true),
    notifyOwnerApprovals: boolean().notNull().default(true),
    notifyFeedback: boolean().notNull().default(true),
    weeklyEmail: boolean().notNull().default(true),
    /**
     * P3-14 (FOLLOWUPS weekly unsubscribe LOW 2): when `weeklyEmail` last went from off to on. Kept by the database
     * (trigger `shops_weekly_email_enabled_at`, 0116); nobody writes it. One-click unsubscribe tokens minted before it
     * are refused, so a leaked old mail can't turn the email off again each time the owner turns it back on.
     */
    weeklyEmailEnabledAt: tz(),
    ...timestamps(),
  },
  (t) => [
    index("shops_location_gist").using("gist", t.location),
    index("shops_status_idx").on(t.status),
    // P3-05 offers search by shop name; built CONCURRENTLY (drizzle/concurrent/0067_…).
    index("shops_name_trgm_idx").using("gin", t.name.op("gin_trgm_ops")),
    index("shops_trading_name_trgm_idx").using("gin", t.tradingName.op("gin_trgm_ops")),
    // An image of another shop can never become this shop's logo or cover (composite key onto uploads). The FKs'
    // indexes are built CONCURRENTLY (drizzle/concurrent/0044_…).
    index("shops_logo_upload_idx")
      .on(t.logoUploadId)
      .where(sql`${t.logoUploadId} IS NOT NULL`),
    index("shops_cover_upload_idx")
      .on(t.coverUploadId)
      .where(sql`${t.coverUploadId} IS NOT NULL`),
    foreignKey({
      name: "shops_logo_upload_fk",
      columns: [t.logoUploadId, t.id],
      foreignColumns: [uploads.id, uploads.shopId],
    }),
    foreignKey({
      name: "shops_cover_upload_fk",
      columns: [t.coverUploadId, t.id],
      foreignColumns: [uploads.id, uploads.shopId],
    }),
    check("shops_shop_code_format", sql`${t.shopCode} ~ '^[2-9A-HJKMNP-TV-Z]{6}$'`),
    // P1-01: the Call button dials this (src/lib/shop-links.ts). Added NOT VALID in 0015 (locking rules).
    check("shops_country", sql`${t.country} IN ('GB', 'SA', 'IN', 'PK')`),
    check("shops_phone_e164", sql`${t.phone} ~ '^\\+[1-9][0-9]{6,14}$'`),
    // P2-02: added NOT VALID in 0039 (locking rules); validated in 0045 (P2-05).
    check(
      "shops_quick_picks_shape",
      sql`jsonb_typeof(${t.quickPicks}) = 'array' AND jsonb_array_length(${t.quickPicks}) <= 8`,
    ),
  ],
);

export const uploadPurpose = pgEnum("upload_purpose", UPLOAD_PURPOSES);
export const uploadStatus = pgEnum("upload_status", UPLOAD_STATUSES);

const quoted = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

/**
 * P2-05: one image upload through the hardened pipeline (SECURITY §8, ARCHITECTURE §8, DECISIONS 30 Nov). The web
 * issues the row (`issued`) with a presigned PUT to `incoming/<shop_id>/<id>` in the private bucket (the key is
 * derived from the row, never stored or taken from a request), marks it `submitted` with the object's ETag, and
 * the `images` job turns it `ready` (variants written) or `rejected`/`failed`. `attached_at`: the image is in
 * use (live logo/cover, gallery row, receipt, reward); `released_at`: it stopped being used (replaced, removed).
 * The hourly sweep deletes the files of unused and released images and marks them `discarded`, expires issued
 * rows nobody finished, and purges receipt photos after 12 months (COMPLIANCE retention).
 */
export const uploads = pgTable(
  "uploads",
  {
    id: id(),
    /** The shop that owns the image; null only for a customer's `listing` photo (P4-01, `owner_user_id`). */
    shopId: uuid().references((): AnyPgColumn => shops.id, { onDelete: "cascade" }),
    /**
     * P4-01: the customer who owns a `listing` photo (null for every shop purpose). RESTRICT: erasure and the
     * seeds delete the objects and rows first (plan §9 LOW), so a user delete never orphans storage.
     */
    ownerUserId: uuid().references(() => users.id, { onDelete: "restrict" }),
    /** Who asked for the URL; kept null after their account is erased (the shop keeps its image). */
    requestedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    purpose: uploadPurpose().notNull(),
    /** The declared type and exact byte size the presigned PUT was signed for. */
    contentType: text().notNull(),
    size: integer().notNull(),
    status: uploadStatus().notNull().default("issued"),
    /** When the presigned URL stops working. */
    expiresAt: tz().notNull(),
    /** The incoming object's ETag at submit: the job reads exactly that object (If-Match). */
    etag: text(),
    submittedAt: tz(),
    processedAt: tz(),
    variants: jsonb().$type<UploadVariant[]>(),
    /**
     * P3-04: a banner the builder rendered keeps its spec (template, overlay text, style) here, so the job's
     * payload carries the upload id only (ARCHITECTURE §6) and the builder can reopen it. Null for uploads.
     */
    renderSpec: jsonb(),
    /** A short code: why it was rejected/failed/discarded (e.g. `animated`, `released`), never free text. */
    reason: text(),
    attachedAt: tz(),
    releasedAt: tz(),
    discardedAt: tz(),
    ...timestamps(),
  },
  (t) => [
    // The target of every composite (upload, shop) key: an upload is only ever used by its own shop.
    uniqueIndex("uploads_id_shop_uq").on(t.id, t.shopId),
    index("uploads_owner_created_idx")
      .on(t.ownerUserId, t.createdAt)
      .where(sql`${t.ownerUserId} IS NOT NULL`),
    // P4-01 (KI-201): `listing` is new in its migration, so the CHECK compares text, never the enum literal.
    check(
      "uploads_owner_shape",
      sql`CASE WHEN ${t.purpose}::text = 'listing' THEN ${t.shopId} IS NULL AND ${t.ownerUserId} IS NOT NULL
          ELSE ${t.shopId} IS NOT NULL AND ${t.ownerUserId} IS NULL END`,
    ),
    index("uploads_shop_created_idx").on(t.shopId, t.createdAt),
    index("uploads_requested_by_idx").on(t.requestedBy),
    index("uploads_open_idx")
      .on(t.createdAt)
      .where(sql`${t.status} IN ('issued', 'submitted')`),
    index("uploads_ready_idx")
      .on(t.processedAt)
      .where(sql`${t.status} = 'ready'`),
    check("uploads_size", sql`${t.size} BETWEEN 1 AND ${sql.raw(String(MAX_UPLOAD_BYTES))}`),
    check(
      "uploads_content_type",
      sql`${t.contentType} IN (${sql.raw(quoted(UPLOAD_CONTENT_TYPES))})`,
    ),
    check("uploads_reason_code", sql`${t.reason} IS NULL OR ${t.reason} ~ '^[a-z_]{1,40}$'`),
    // KI-201: `offer_banner` is new in 0065, so the CHECK compares text, never the enum literal.
    check(
      "uploads_render_spec",
      sql`${t.renderSpec} IS NULL OR (${t.purpose}::text = 'offer_banner' AND jsonb_typeof(${t.renderSpec}) = 'object' AND pg_column_size(${t.renderSpec}) <= 4096)`,
    ),
    check(
      "uploads_variants_array",
      sql`${t.variants} IS NULL OR jsonb_typeof(${t.variants}) = 'array'`,
    ),
    check(
      "uploads_shape",
      sql`CASE ${t.status}
        WHEN 'issued' THEN ${t.etag} IS NULL AND ${t.submittedAt} IS NULL AND ${t.processedAt} IS NULL
          AND ${t.variants} IS NULL AND ${t.reason} IS NULL AND ${t.attachedAt} IS NULL AND ${t.releasedAt} IS NULL
          AND ${t.discardedAt} IS NULL
        WHEN 'submitted' THEN ${t.etag} IS NOT NULL AND ${t.submittedAt} IS NOT NULL AND ${t.processedAt} IS NULL
          AND ${t.variants} IS NULL AND ${t.reason} IS NULL AND ${t.discardedAt} IS NULL
        WHEN 'ready' THEN ${t.etag} IS NOT NULL AND ${t.processedAt} IS NOT NULL AND ${t.variants} IS NOT NULL
          AND ${t.reason} IS NULL AND ${t.discardedAt} IS NULL
        WHEN 'expired' THEN ${t.submittedAt} IS NULL AND ${t.variants} IS NULL AND ${t.discardedAt} IS NOT NULL
        WHEN 'discarded' THEN ${t.reason} IS NOT NULL AND ${t.discardedAt} IS NOT NULL
        ELSE ${t.reason} IS NOT NULL AND ${t.processedAt} IS NOT NULL AND ${t.variants} IS NULL END`,
    ),
  ],
);

export const shopStaff = pgTable(
  "shop_staff",
  {
    id: id(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: shopStaffRole().notNull().default("staff"),
    /** Max gold one award may carry without owner approval; null = no limit (owners). */
    perAwardLimit: integer(),
    /** P2-03: a staff member may reveal a member's phone (logged); owners always may. The owner sets it (P2-04). */
    canRevealPhone: boolean().notNull().default(false),
    /**
     * P3-04: a staff member may create, edit and end the shop's offers (PRODUCT §2 "offers (if allowed by owner)");
     * owners always may. Off by default and after any role change or re-activation (0065 trigger); the owner sets it.
     */
    canManageOffers: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    invitedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("shop_staff_shop_user_uq").on(t.shopId, t.userId),
    index("shop_staff_user_id_idx").on(t.userId),
    index("shop_staff_invited_by_idx").on(t.invitedBy),
    check(
      "shop_staff_per_award_limit_positive",
      sql`${t.perAwardLimit} IS NULL OR ${t.perAwardLimit} > 0`,
    ),
  ],
);

/** Platform team. One row per admin user; deny by default when absent or inactive. */
export const adminMembers = pgTable(
  "admin_members",
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    role: adminRole().notNull(),
    active: boolean().notNull().default(true),
    invitedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /**
     * P5-07 (plan row 7): the sealed break-glass owner. Made and removed only by the `break-glass` CLI (moz_worker);
     * the web can't change it (trigger `admin_members_break_glass_seal`, 0142), it never counts as the last owner, it
     * is exempt from the owner passkey rule, its session lasts 30 min and every sign-in raises a critical alert.
     */
    breakGlass: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("admin_members_invited_by_idx").on(t.invitedBy),
    // At most one break-glass account per environment.
    uniqueIndex("admin_members_one_break_glass")
      .on(t.breakGlass)
      .where(sql`${t.breakGlass}`),
  ],
);

/** Status label from lifetime ingots (engine `TIERS`); the membership keeps the highest reached. */
export const membershipTier = pgEnum("membership_tier", ["bronze", "silver", "gold"]);

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    joinedAt: tz().notNull().defaultNow(),
    muted: boolean().notNull().default(false),
    /** null = not asked yet; the join flow asks clearly (PECR). */
    marketingOptIn: boolean(),
    leftAt: tz(),
    purchaseCount: integer().notNull().default(0),
    lastVisitAt: tz(),
    /**
     * P1-07: gold in the current ingot and ingots filled so far (the Wallet reads them; P1-12 approvals write
     * them with the ledger). Server-owned: the web role can't set them (memberships guard, 0025).
     */
    progressGold: integer().notNull().default(0),
    ingotsCompleted: integer().notNull().default(0),
    /**
     * P1-12 (C-60, C-66; engine `MemberState`): the rest of the loyalty state, written by approvals with the
     * ledger. `ingotStartedAt` null = the current ingot started at `joinedAt` (no backfill in a migration,
     * ENGINEERING §6). `tier` is the highest reached (never lowered); the streak is the engine's `StreakState`.
     */
    ingotStartedAt: tz(),
    milestonesReached: smallint()
      .array()
      .notNull()
      .default(sql`'{}'::smallint[]`),
    goldShortfall: integer().notNull().default(0),
    tier: membershipTier().notNull().default("bronze"),
    streakWeeks: integer().notNull().default(0),
    streakLastWeekStart: date({ mode: "string" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("memberships_user_shop_uq").on(t.userId, t.shopId),
    index("memberships_shop_id_idx").on(t.shopId),
    // P2-03 Customers table: one keyset index per sort (built CONCURRENTLY, drizzle/concurrent/0040_…).
    index("memberships_shop_recent_idx").on(
      t.shopId,
      sql`(coalesce(${t.lastVisitAt}, ${t.joinedAt})) DESC`,
      t.id.desc(),
    ),
    index("memberships_shop_joined_idx").on(t.shopId, t.joinedAt.desc(), t.id.desc()),
    index("memberships_shop_visits_idx").on(t.shopId, t.purchaseCount.desc(), t.id.desc()),
    // P2-03 Top 10%: the shop's left members, left out of the ranking as a small set.
    index("memberships_shop_left_idx")
      .on(t.shopId)
      .where(sql`${t.leftAt} IS NOT NULL`),
    check("memberships_purchase_count_non_negative", sql`${t.purchaseCount} >= 0`),
    check("memberships_progress_gold_non_negative", sql`${t.progressGold} >= 0`),
    check("memberships_ingots_completed_non_negative", sql`${t.ingotsCompleted} >= 0`),
    check("memberships_gold_shortfall_non_negative", sql`${t.goldShortfall} >= 0`),
    check("memberships_streak_weeks_non_negative", sql`${t.streakWeeks} >= 0`),
  ],
);

/**
 * Append-only (UPDATE/DELETE/TRUNCATE blocked by trigger). No FKs so rows survive user deletion. Partitioned
 * monthly by `at` (P2-13 step F2, migration 0077; Drizzle does not model partitioning, so the SQL is hand-edited and
 * the primary key is `(id, at)`); retention drops whole months past 2 years.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid()
      .notNull()
      .$defaultFn(() => newId()),
    actorId: uuid(),
    actorRole: text().notNull(),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: text(),
    meta: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ipHash: text(),
    at: tz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.id, t.at] }),
    index("audit_logs_actor_idx").on(t.actorId, t.at),
    index("audit_logs_entity_idx").on(t.entity, t.entityId),
    index("audit_logs_action_idx").on(t.action, t.at),
    // P2-15: the Audit log pages by (at, id) newest first; built in the migration (partitioned parent, 0087).
    index("audit_logs_at_idx").on(t.at, t.id),
  ],
);

export const featureFlags = pgTable(
  "feature_flags",
  {
    key: text().primaryKey(),
    enabled: boolean().notNull().default(false),
    description: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [index("feature_flags_updated_by_idx").on(t.updatedBy)],
);

/**
 * Admin-editable content (ARCHITECTURE §4: feedback chips, keywords, templates, shop categories).
 * One JSON document per key; each consumer validates its value with its own Zod schema on read.
 */
export const contentSettings = pgTable(
  "content_settings",
  {
    key: text().primaryKey(),
    value: jsonb().$type<unknown>().notNull(),
    description: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    index("content_settings_updated_by_idx").on(t.updatedBy),
    check("content_settings_key_format", sql`${t.key} ~ '^[a-z][a-z0-9_]{1,62}$'`),
  ],
);
