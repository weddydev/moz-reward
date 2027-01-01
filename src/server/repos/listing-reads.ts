import "server-only";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { LngLat } from "@/lib/geo";
import type { FeedCursor, NearCursor } from "@/lib/marketplace/cursor";
import type { ListingStatus, SellerType } from "@/lib/marketplace/listing-fields";
import type { Currency } from "@/lib/money";
import type { UploadVariant } from "@/lib/uploads";
import { REVIEW_USER_IDS } from "@/server/auth/review-account";
import type { CustomerScope, PublicScope } from "@/server/authz/scope";
import { listings, userBlocks } from "@/server/db/schema";
import { type Executor, ownedBy, withScope } from "./_base";
import { isReviewer, sellerOnViewersSide } from "./review-wall";

/**
 * P4-01 step E: what buyers read of the marketplace, as the web role (moz_app) under a visitor's or a customer's
 * scope. One rule for a live listing, written out here as the app filter and repeated by RLS (0122/0124
 * `listings_live_read`, `listings_public_read`): active, not expired, the seller's account open (not admin-blocked,
 * not erased) and, for a customer, no block either way. Trigram search and distance run in ids-only definers (0124,
 * owner moz_listing: ILIKE and ST_DWithin aren't leakproof, so the indexes can't serve them under RLS); the cards are
 * then read here under RLS. Photos, seller names and the ended state come from definers too, since moz_app reads no
 * other user's uploads, profile or ended listing. No query names `contact_phone_enc`.
 */
export type MarketReadScope = PublicScope | CustomerScope;

/** Search statements stop after this long (plan §9 SHOULD: statement timeout), below the web's 5 s. */
export const SEARCH_TIMEOUT_MS = 2_000;

const caller = (scope: MarketReadScope): string | null =>
  scope.kind === "customer" ? scope.userId : null;

/** The live-listing rule (the app filter; RLS says the same, except the currency, which is the app's alone). */
function live(scope: MarketReadScope): SQL {
  const user = caller(scope);
  const rule = [
    sql`${listings.status} = 'active'`,
    sql`${listings.expiresAt} > now()`,
    // IC-4: the Market is UK only; a listing in another currency (from before) is shown to nobody but its owner.
    sql`${listings.currency} = 'GBP'`,
    sellerOnViewersSide(listings.sellerId, scope),
    sql`public.listing_seller_open(${listings.sellerId})`,
    ...(user ? [sql`NOT public.app_blocked_between(${user}::uuid, ${listings.sellerId})`] : []),
  ];
  return sql`(${sql.join(rule, sql` AND `)})`;
}

/** Epoch microseconds as text: the feed cursor's exact sort key (a JS Date would drop the microseconds). */
const createdMicros = sql<string>`(extract(epoch FROM ${listings.createdAt}) * 1000000)::bigint::text`;

export type ListingCardRow = {
  id: string;
  sellerId: string;
  title: string;
  pricePence: number;
  currency: Currency;
  category: string;
  areaLabel: string;
  sellerType: SellerType;
  businessName: string | null;
  createdAt: Date;
  expiresAt: Date;
  /** The feed cursor of this row. */
  at: string;
};

const CARD = {
  id: listings.id,
  sellerId: listings.sellerId,
  title: listings.title,
  pricePence: listings.pricePence,
  currency: listings.currency,
  category: listings.category,
  areaLabel: listings.areaLabel,
  sellerType: listings.sellerType,
  businessName: listings.businessName,
  createdAt: listings.createdAt,
  expiresAt: listings.expiresAt,
  at: createdMicros,
} as const;

export type CardFilter = {
  limit: number;
  category?: string | null;
  after?: FeedCursor | null;
  /** Exactly these listings (a search's or near me's page), still under the live rule. */
  ids?: readonly string[];
  sellerId?: string;
  excludeId?: string;
};

/**
 * The feed's order, spelled exactly as `listings_active_feed_idx` / `listings_category_feed_idx` are built (KI-256:
 * a plain `DESC` means NULLS FIRST, which those indexes can't supply, so every page sorted every live listing). Both
 * columns are NOT NULL, so the order and the cursor are the same as before.
 */
const FEED_ORDER = sql`${listings.createdAt} DESC NULLS LAST, ${listings.id} DESC NULLS LAST`;

/**
 * KI-256: the live rule's opaque functions (the app filter's and the RLS policy's `listing_seller_open`,
 * `app_blocked_between`, each a fixed 1/3 to the planner, which SQL can't change) make it expect a handful of live
 * rows, under the page's LIMIT, so it reads and checks every live listing and sorts them (~180 ms at 10,000) instead of
 * walking the feed index and stopping after one page (~3 ms). A feed page (newest first, no id list, no seller) is
 * read with sorting off in its own short transaction (that one statement): the plan walks the index in order and
 * stops at the LIMIT. Every filter, the app's and RLS's, is unchanged.
 */
const walkFeedIndex = (q: Executor) =>
  q.execute(sql`SELECT set_config('enable_sort', 'off', true)`);

/** Live listings, newest first (keyset on creation time and id). */
export async function readListingCards(
  scope: MarketReadScope,
  f: CardFilter,
): Promise<ListingCardRow[]> {
  if (f.ids?.length === 0) return [];
  const feedPage = !f.ids && !f.sellerId;
  return withScope(scope, async (q) => {
    if (feedPage) await walkFeedIndex(q);
    return q
      .select(CARD)
      .from(listings)
      .where(
        and(
          live(scope),
          f.ids ? inArray(listings.id, [...f.ids]) : undefined,
          f.category ? eq(listings.category, f.category) : undefined,
          f.sellerId ? eq(listings.sellerId, f.sellerId) : undefined,
          f.excludeId ? sql`${listings.id} <> ${f.excludeId}::uuid` : undefined,
          f.after
            ? sql`(${listings.createdAt}, ${listings.id})
                  < ('epoch'::timestamptz + ${f.after.at}::bigint * interval '1 microsecond', ${f.after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(FEED_ORDER)
      .limit(f.limit);
  });
}

/** Caps this transaction's statements (search only). */
const capStatements = (q: Executor) =>
  q.execute(sql`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`);

/** A search page's ids with their feed cursors, newest first (`pattern` already escaped, with its `%…%`). */
export async function searchListingIds(
  scope: MarketReadScope,
  s: { pattern: string; category: string | null; after: FeedCursor | null; limit: number },
): Promise<{ id: string; at: string }[]> {
  return withScope(scope, async (q) => {
    await capStatements(q);
    const afterAt = s.after
      ? sql`'epoch'::timestamptz + ${s.after.at}::bigint * interval '1 microsecond'`
      : sql`NULL::timestamptz`;
    const rows = await q.execute<{ id: string; at: string }>(
      sql`SELECT listing_id AS id, (extract(epoch FROM created_at) * 1000000)::bigint::text AS at
            FROM public.listing_feed_search(${s.pattern}, ${s.category}::text, ${afterAt},
                                            ${s.after?.id ?? null}::uuid, ${s.limit}::int)`,
    );
    return [...rows];
  });
}

/** Live listings whose district centre is within `radiusM` of `centre`, nearest first, then newest (ids and whole metres). */
export async function nearListingIds(
  scope: MarketReadScope,
  n: {
    centre: LngLat;
    radiusM: number;
    category: string | null;
    pattern: string | null;
    after: NearCursor | null;
    limit: number;
  },
): Promise<{ id: string; distanceM: number }[]> {
  return withScope(scope, async (q) => {
    if (n.pattern) await capStatements(q);
    const rows = await q.execute<{ id: string; distance_m: number }>(
      sql`SELECT listing_id AS id, distance_m FROM public.listing_feed_near(
            ${n.centre.lng}::float8, ${n.centre.lat}::float8, ${n.radiusM}::int, ${n.category}::text,
            ${n.pattern}::text, ${n.after?.m ?? null}::int, ${n.after?.id ?? null}::uuid, ${n.limit}::int)`,
    );
    return [...rows].map((r) => ({ id: r.id, distanceM: r.distance_m }));
  });
}

export type ListingPhotoRow = { uploadId: string; variants: UploadVariant[] };

/** At most this many listings per `listing_photo_variants()` call (the definer refuses more). */
const PHOTOS_BATCH = 60;

/** Live listings' photos in order (the public copies' variants); a listing without any is absent. */
export async function readListingPhotos(
  scope: MarketReadScope,
  listingIds: readonly string[],
): Promise<Map<string, ListingPhotoRow[]>> {
  const out = new Map<string, ListingPhotoRow[]>();
  const ids = [...new Set(listingIds)];
  for (let i = 0; i < ids.length; i += PHOTOS_BATCH) {
    const batch = ids.slice(i, i + PHOTOS_BATCH);
    const rows = await withScope(scope, (q) =>
      q.execute<{ listing_id: string; upload_id: string; variants: UploadVariant[] | null }>(
        sql`SELECT listing_id, upload_id, variants
              FROM public.listing_photo_variants(${`{${batch.join(",")}}`}::uuid[])`,
      ),
    );
    for (const r of rows) {
      const list = out.get(r.listing_id) ?? [];
      list.push({ uploadId: r.upload_id, variants: r.variants ?? [] });
      out.set(r.listing_id, list);
    }
  }
  return out;
}

/** A seller's public facts: never the surname, email or number. */
export type SellerRow = {
  sellerId: string;
  sellerCode: string;
  firstName: string | null;
  initial: string | null;
  memberSince: Date;
};

type SellerDbRow = {
  seller_id: string;
  seller_code: string;
  first_name: string | null;
  initial: string | null;
  member_since: string | Date;
};

const toSeller = (r: SellerDbRow): SellerRow => ({
  sellerId: r.seller_id,
  sellerCode: r.seller_code,
  firstName: r.first_name || null,
  initial: r.initial || null,
  memberSince: new Date(r.member_since),
});

/** Sellers with a live listing this viewer may see (open account, no block either way). */
export async function readListingSellers(
  scope: MarketReadScope,
  sellerIds: readonly string[],
): Promise<Map<string, SellerRow>> {
  const ids = [...new Set(sellerIds)];
  if (ids.length === 0) return new Map();
  const out = new Map<string, SellerRow>();
  for (let i = 0; i < ids.length; i += PHOTOS_BATCH) {
    const batch = ids.slice(i, i + PHOTOS_BATCH);
    const rows = await withScope(scope, (q) =>
      q.execute<SellerDbRow>(
        sql`SELECT * FROM public.listing_sellers(${`{${batch.join(",")}}`}::uuid[])`,
      ),
    );
    for (const r of rows) out.set(r.seller_id, toSeller(r));
  }
  return out;
}

/** The seller a profile code names, under the same rule; null for an unknown code or a seller this viewer can't see. */
export async function readSellerByCode(
  scope: MarketReadScope,
  code: string,
): Promise<SellerRow | null> {
  const [row] = await withScope(scope, (q) =>
    q.execute<SellerDbRow>(sql`SELECT * FROM public.listing_seller_by_code(${code})`),
  );
  return row ? toSeller(row) : null;
}

/** A non-owner's view of a listing: 'live', 'ended' (sold, ended or expired), or null (pending, removed, unknown). */
export async function readListingState(
  scope: MarketReadScope,
  id: string,
): Promise<"live" | "ended" | null> {
  const [row] = await withScope(scope, (q) =>
    q.execute<{ state: "live" | "ended" | null }>(
      sql`SELECT public.listing_public_state(${id}::uuid) AS state`,
    ),
  );
  return row?.state ?? null;
}

export type ListingDetailRow = ListingCardRow & {
  status: ListingStatus;
  description: string;
  businessAddress: string | null;
  areaPoint: LngLat | null;
  version: number;
  updatedAt: Date;
  /** P4-03: the seller hid their number (not secret: the card says so instead of Reveal). */
  contactPhoneHidden: boolean;
  /** The caller's own listing (any status). */
  own: boolean;
};

/** One listing: live for this viewer, or the customer's own in any state; null otherwise. */
export async function readListingDetail(
  scope: MarketReadScope,
  id: string,
): Promise<ListingDetailRow | null> {
  const user = caller(scope);
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        ...CARD,
        status: listings.status,
        description: listings.description,
        businessAddress: listings.businessAddress,
        areaPoint: listings.areaPoint,
        version: listings.version,
        updatedAt: listings.updatedAt,
        contactPhoneHidden: listings.contactPhoneHidden,
        own: user ? sql<boolean>`${listings.sellerId} = ${user}::uuid` : sql<boolean>`false`,
      })
      .from(listings)
      .where(
        and(
          eq(listings.id, id),
          scope.kind === "customer"
            ? sql`(${live(scope)} OR ${ownedBy(listings.sellerId, scope)})`
            : live(scope),
        ),
      )
      .limit(1),
  );
  return row ?? null;
}

// ── blocks (customers only) ──────────────────────────────────────────────────────────────────────────────

/**
 * The user a block names: a listing's seller or a seller code's; null when unknown, the caller themself or across the
 * review account's wall (W7), whose seal would otherwise answer a guessed id with an error.
 */
export async function readBlockTarget(
  scope: CustomerScope,
  ref: { listingId: string } | { sellerCode: string },
): Promise<string | null> {
  const [listingId, code] = "listingId" in ref ? [ref.listingId, null] : [null, ref.sellerCode];
  const [row] = await withScope(scope, (q) =>
    q.execute<{ target: string | null }>(
      sql`SELECT public.marketplace_block_target(${listingId}::uuid, ${code}::text) AS target`,
    ),
  );
  const target = row?.target ?? null;
  return target && REVIEW_USER_IDS.includes(target) === isReviewer(scope) ? target : null;
}

/** The caller blocks `blockedId` (again: nothing changes). `user_blocks_limit` refuses a 501st. */
export async function insertOwnBlock(scope: CustomerScope, blockedId: string): Promise<void> {
  await withScope(scope, (q) =>
    q.insert(userBlocks).values({ blockerId: scope.userId, blockedId }).onConflictDoNothing(),
  );
}

export async function deleteOwnBlock(scope: CustomerScope, blockedId: string): Promise<void> {
  await withScope(scope, (q) =>
    q
      .delete(userBlocks)
      .where(ownedBy(userBlocks.blockerId, scope, eq(userBlocks.blockedId, blockedId))),
  );
}

export type OwnBlockRow = {
  sellerCode: string;
  firstName: string | null;
  initial: string | null;
  blockedAt: Date;
};

/** The caller's blocks, newest first (Me), each with the seller's code and first name + initial. */
export async function readOwnBlocks(scope: CustomerScope): Promise<OwnBlockRow[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      seller_code: string;
      first_name: string | null;
      initial: string | null;
      blocked_at: string | Date;
    }>(sql`SELECT * FROM public.own_blocked_sellers()`),
  );
  return [...rows].map((r) => ({
    sellerCode: r.seller_code,
    firstName: r.first_name || null,
    initial: r.initial || null,
    blockedAt: new Date(r.blocked_at),
  }));
}
