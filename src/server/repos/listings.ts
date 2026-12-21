import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { LngLat } from "@/lib/geo";
import type { ListingStatus, SellerType } from "@/lib/marketplace/listing-fields";
import type { Currency } from "@/lib/money";
import type { UploadStatus } from "@/lib/uploads";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import {
  customerProfiles,
  listingPhotos,
  listings,
  marketplaceSellers,
  marketplaceSuspensions,
  uploads,
  users,
} from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

/**
 * P4-01 step D: the seller's own listings, as the web role (moz_app) under the customer's scope. RLS
 * (0122 `listings_own_*`, `listing_photos_own_*`, `uploads_owner_*`) says the same as every `ownedBy` here; the
 * guard trigger (`listings_guard`) decides status, times and version on insert and the allowed transitions on
 * update; `listing_admit` (definer) holds the 3-active, daily and 18+ walls. The sealed phone is written, never read
 * (moz_app has no SELECT on it, §9 MUST 8): no query here names `contact_phone_enc` in a select or `returning`.
 */

/** What decides whether this customer may sell now (users row and profile; both own rows under RLS). */
export type SellerStandingRow = {
  blocked: boolean;
  erased: boolean;
  adult: boolean;
  hasSellerRow: boolean;
  /** P4-04 (C-218): a marketplace suspension (own row, RLS `marketplace_suspensions_own_read`). */
  suspended: boolean;
};

export async function readSellerStanding(
  scope: CustomerScope,
  tx?: Transaction,
): Promise<SellerStandingRow> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          blockedAt: users.blockedAt,
          erasedAt: users.erasedAt,
          adult: customerProfiles.isAdultConfirmed,
          profileErasedAt: customerProfiles.erasedAt,
          seller: marketplaceSellers.userId,
          suspendedBy: marketplaceSuspensions.userId,
        })
        .from(users)
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .leftJoin(marketplaceSellers, eq(marketplaceSellers.userId, users.id))
        .leftJoin(marketplaceSuspensions, eq(marketplaceSuspensions.userId, users.id))
        .where(eq(users.id, scope.userId))
        .limit(1),
    tx,
  );
  return {
    blocked: row?.blockedAt != null,
    erased: !row || row.erasedAt !== null || row.profileErasedAt != null,
    adult: row?.adult === true,
    hasSellerRow: row?.seller != null,
    suspended: row?.suspendedBy != null,
  };
}

/**
 * The caller's `marketplace_sellers` row, created once with a fresh code (`listings_posted` starts at 0; only
 * `listing_admit` raises it). A parallel first create inserts nothing and finds the other's row; a code collision
 * (60 random bits) inserts nothing and tries a fresh code, a few times.
 */
export async function ensureSellerRow(
  scope: CustomerScope,
  newCode: () => string,
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    async (q) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await q
          .insert(marketplaceSellers)
          .values({ userId: scope.userId, sellerCode: newCode() })
          .onConflictDoNothing();
        const [row] = await q
          .select({ userId: marketplaceSellers.userId })
          .from(marketplaceSellers)
          .where(ownedBy(marketplaceSellers.userId, scope))
          .limit(1);
        if (row) return;
      }
      throw new Error("ensureSellerRow: no seller row after 3 codes");
    },
    tx,
  );
}

/** The caller's own seller code, or null before their first listing (step G: their own profile). */
export async function readOwnSellerCode(scope: CustomerScope): Promise<string | null> {
  return withScope(scope, async (q) => {
    const [row] = await q
      .select({ code: marketplaceSellers.sellerCode })
      .from(marketplaceSellers)
      .where(ownedBy(marketplaceSellers.userId, scope))
      .limit(1);
    return row?.code ?? null;
  });
}

/** One of the caller's own `listing` uploads, as the attach check needs it. Another user's id is never returned. */
export type OwnListingUpload = {
  id: string;
  status: UploadStatus;
  attached: boolean;
  released: boolean;
  /** Processed within the attach window (`uploads_guard`: `processed_at > now() - 20 h`). */
  fresh: boolean;
};

export async function readOwnListingUploads(
  scope: CustomerScope,
  ids: readonly string[],
  tx: Transaction,
): Promise<OwnListingUpload[]> {
  if (ids.length === 0) return [];
  return withScope(
    scope,
    (q) =>
      q
        .select({
          id: uploads.id,
          status: uploads.status,
          attached: sql<boolean>`${uploads.attachedAt} IS NOT NULL`,
          released: sql<boolean>`${uploads.releasedAt} IS NOT NULL`,
          fresh: sql<boolean>`coalesce(${uploads.processedAt} > now() - interval '20 hours', false)`,
        })
        .from(uploads)
        .where(
          and(
            inArray(uploads.id, [...ids]),
            isNull(uploads.shopId),
            ownedBy(uploads.ownerUserId, scope),
            sql`${uploads.purpose}::text = 'listing'`,
          ),
        ),
    tx,
  );
}

export type NewListingRow = {
  id: string;
  title: string;
  description: string;
  pricePence: number;
  /** DI-03: what `pricePence` counts (minor units of this currency). */
  currency: Currency;
  category: string;
  areaLabel: string;
  areaDistrict: string | null;
  areaPoint: LngLat | null;
  sellerType: SellerType;
  businessName: string | null;
  businessAddress: string | null;
  contactPhoneEnc: string;
  contactPhoneKeyId: string;
  contactPhoneHidden: boolean;
  /**
   * P4-04 (C-212): the keyword matcher's hits on the title and description, or null when clean. The guard merges them
   * into what the row holds and holds the listing for review; the web role never reads them back.
   */
  heldTerms: string[] | null;
};

export type ListingWritten = {
  id: string;
  status: ListingStatus;
  expiresAt: Date;
  version: number;
  /** P4-03: the seller hid their number (Reveal answers "hidden"); not secret, the listing page says so. */
  contactPhoneHidden: boolean;
};

/** A locked row's update always returns it; none means the caller's lock or check is wrong. */
function written(row: ListingWritten | undefined): ListingWritten {
  if (!row) throw new Error("listings: the locked row was not updated");
  return row;
}

const WRITTEN = {
  id: listings.id,
  status: listings.status,
  expiresAt: listings.expiresAt,
  version: listings.version,
  contactPhoneHidden: listings.contactPhoneHidden,
} as const;

/**
 * Inserts the caller's listing. `status`, `created_at`, `expires_at`, `ended_at` and `version` are the guard's
 * (the values sent here are placeholders it replaces); `listing_admit` refuses a 4th active, an 11th today or a
 * seller without 18+ confirmation, by constraint name.
 */
export async function insertOwnListing(
  scope: CustomerScope,
  row: NewListingRow,
  tx: Transaction,
): Promise<ListingWritten> {
  const [made] = await withScope(
    scope,
    (q) =>
      q
        .insert(listings)
        .values({ ...row, sellerId: scope.userId, status: "pending_review", expiresAt: sql`now()` })
        .returning(WRITTEN),
    tx,
  );
  if (!made) throw new Error("insertOwnListing: no row");
  return made;
}

/** P4-04: the text is read too, so an edit that leaves the title and description alone isn't checked again. */
export type OwnListingForChange = ListingWritten & {
  photoIds: string[];
  title: string;
  description: string;
  currency: Currency;
};

/** The caller's listing, locked for this change, with its photos in order; null when it isn't theirs or is gone. */
export async function lockOwnListing(
  scope: CustomerScope,
  id: string,
  tx: Transaction,
): Promise<OwnListingForChange | null> {
  return withScope(
    scope,
    async (q) => {
      const [row] = await q
        .select({
          ...WRITTEN,
          title: listings.title,
          description: listings.description,
          currency: listings.currency,
        })
        .from(listings)
        .where(and(eq(listings.id, id), ownedBy(listings.sellerId, scope)))
        .limit(1)
        .for("update");
      if (!row) return null;
      const photos = await q
        .select({ uploadId: listingPhotos.uploadId })
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, id))
        .orderBy(asc(listingPhotos.position));
      return { ...row, photoIds: photos.map((p) => p.uploadId) };
    },
    tx,
  );
}

export type ListingContent = Omit<
  NewListingRow,
  // The currency is set when the listing is created and never changes (DI-03; moz_app may not update it).
  "id" | "currency" | "contactPhoneEnc" | "contactPhoneKeyId" | "contactPhoneHidden"
> & {
  contactPhone: { enc: string; keyId: string } | null;
};

/**
 * The edit: content columns and version + 1, from the version the form read. The caller holds the row's lock
 * (`lockOwnListing`) and has compared the version, so no row here is a broken invariant.
 */
export async function updateOwnListingContent(
  scope: CustomerScope,
  id: string,
  version: number,
  content: ListingContent,
  tx: Transaction,
): Promise<ListingWritten> {
  // A clean text sends no terms: the guard keeps what the row holds (terms only grow under the web role).
  const { contactPhone, heldTerms, ...rest } = content;
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(listings)
        .set({
          ...rest,
          ...(heldTerms ? { heldTerms } : {}),
          ...(contactPhone
            ? { contactPhoneEnc: contactPhone.enc, contactPhoneKeyId: contactPhone.keyId }
            : {}),
          version: sql`${listings.version} + 1`,
        })
        .where(
          and(
            eq(listings.id, id),
            ownedBy(listings.sellerId, scope),
            eq(listings.version, version),
          ),
        )
        .returning(WRITTEN),
    tx,
  );
  return written(row);
}

/** Renew: 30 days from now (the guard's exact rule); an expired one re-enters the 3-active wall. Row locked. */
export async function renewOwnListing(
  scope: CustomerScope,
  id: string,
  tx: Transaction,
): Promise<ListingWritten> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(listings)
        .set({ expiresAt: sql`now() + interval '30 days'`, version: sql`${listings.version} + 1` })
        .where(and(eq(listings.id, id), ownedBy(listings.sellerId, scope)))
        .returning(WRITTEN),
    tx,
  );
  return written(row);
}

/** Sold (an active listing) or ended (the seller's delete): `ended_at` now, which starts the 30-day purge. Row locked. */
export async function closeOwnListing(
  scope: CustomerScope,
  id: string,
  status: "sold" | "ended",
  tx: Transaction,
): Promise<ListingWritten> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(listings)
        .set({ status, endedAt: sql`now()`, version: sql`${listings.version} + 1` })
        .where(and(eq(listings.id, id), ownedBy(listings.sellerId, scope)))
        .returning(WRITTEN),
    tx,
  );
  return written(row);
}

/**
 * P4-03 (plan §5.1, D8): hide or show the number on the caller's locked open listing. Only this column (and
 * `updated_at`) changes and the version stays, so an open edit form isn't made stale (`listings_guard` refuses
 * anything else in the same update). The reveal definer reads the column, so the next reveal sees it at once.
 */
export async function setOwnListingPhoneHidden(
  scope: CustomerScope,
  id: string,
  hidden: boolean,
  tx: Transaction,
): Promise<ListingWritten> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(listings)
        .set({ contactPhoneHidden: hidden, updatedAt: sql`now()` })
        .where(and(eq(listings.id, id), ownedBy(listings.sellerId, scope)))
        .returning(WRITTEN),
    tx,
  );
  return written(row);
}

/**
 * Sets the listing's photos to `uploadIds`, in order: the rows are replaced (the guard re-checks each upload), the
 * new uploads attached beside their rows (`uploads_guard`: attach only with a `listing_photos` row of this
 * transaction), and each upload no longer named released in the same transaction (§9 MUST 1). The caller has
 * checked each new upload is unattached; the unique `upload_id` refuses a parallel save that names it too.
 */
export async function replaceOwnListingPhotos(
  scope: CustomerScope,
  listingId: string,
  uploadIds: readonly string[],
  change: { attach: readonly string[]; release: readonly string[] },
  tx: Transaction,
): Promise<void> {
  await withScope(
    scope,
    async (q) => {
      await q.delete(listingPhotos).where(eq(listingPhotos.listingId, listingId));
      if (uploadIds.length > 0)
        await q
          .insert(listingPhotos)
          .values(uploadIds.map((uploadId, position) => ({ listingId, uploadId, position })));
      if (change.attach.length > 0) {
        const rows = await q
          .update(uploads)
          .set({ attachedAt: sql`now()` })
          .where(
            and(
              inArray(uploads.id, [...change.attach]),
              ownedBy(uploads.ownerUserId, scope),
              isNull(uploads.attachedAt),
            ),
          )
          .returning({ id: uploads.id });
        if (rows.length !== change.attach.length)
          throw new Error("replaceOwnListingPhotos: a new photo was attached already");
      }
      if (change.release.length > 0)
        await q
          .update(uploads)
          .set({ releasedAt: sql`now()` })
          .where(
            and(
              inArray(uploads.id, [...change.release]),
              ownedBy(uploads.ownerUserId, scope),
              isNull(uploads.releasedAt),
            ),
          );
    },
    tx,
  );
}

// ── the seller's own listings (step G2: My listings and the edit form) ──────────────────────────────────────

/** One of the caller's listings as My listings shows it: content, state and the first photo's upload id. */
export type OwnListingRow = {
  id: string;
  status: ListingStatus;
  title: string;
  pricePence: number;
  /** DI-03: what `pricePence` counts (minor units of this currency). */
  currency: Currency;
  category: string;
  areaLabel: string;
  sellerType: SellerType;
  businessName: string | null;
  createdAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  version: number;
  /** P4-03: the number is hidden (My listings' switch, the edit form's checkbox). */
  contactPhoneHidden: boolean;
  /** The first photo's upload (shown through the owner preview route: it may not be public yet). */
  firstPhotoId: string | null;
};

/** At most this many of the caller's listings are listed (≤ 10 a day, ended ones purged 30 days later). */
export const OWN_LISTINGS_MAX = 100;

const OWN_CONTENT = {
  id: listings.id,
  status: listings.status,
  title: listings.title,
  pricePence: listings.pricePence,
  currency: listings.currency,
  category: listings.category,
  areaLabel: listings.areaLabel,
  sellerType: listings.sellerType,
  businessName: listings.businessName,
  createdAt: listings.createdAt,
  expiresAt: listings.expiresAt,
  endedAt: listings.endedAt,
  version: listings.version,
  contactPhoneHidden: listings.contactPhoneHidden,
} as const;

/**
 * The caller's own listings in every state, newest first. Only their rows (the app filter; RLS `listings_own_*`
 * says the same); never the sealed number (moz_app can't read it).
 */
export async function readOwnListings(scope: CustomerScope): Promise<OwnListingRow[]> {
  return withScope(scope, (q) =>
    q
      .select({
        ...OWN_CONTENT,
        firstPhotoId: sql<string | null>`(
          SELECT lp.upload_id FROM listing_photos lp
           WHERE lp.listing_id = ${listings.id}
           ORDER BY lp.position LIMIT 1)`,
      })
      .from(listings)
      .where(ownedBy(listings.sellerId, scope))
      .orderBy(sql`${listings.createdAt} DESC, ${listings.id} DESC`)
      .limit(OWN_LISTINGS_MAX),
  );
}

/** What the edit form starts from: the listing's content, its photos in order and the version it read. */
export type OwnListingForEdit = OwnListingRow & {
  description: string;
  businessAddress: string | null;
  photoIds: string[];
};

/** The caller's own listing for the edit form; null when it isn't theirs or is gone (one answer for both). */
export async function readOwnListingForEdit(
  scope: CustomerScope,
  id: string,
): Promise<OwnListingForEdit | null> {
  return withScope(scope, async (q) => {
    const [row] = await q
      .select({
        ...OWN_CONTENT,
        description: listings.description,
        businessAddress: listings.businessAddress,
      })
      .from(listings)
      .where(and(eq(listings.id, id), ownedBy(listings.sellerId, scope)))
      .limit(1);
    if (!row) return null;
    const photos = await q
      .select({ uploadId: listingPhotos.uploadId })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, id))
      .orderBy(asc(listingPhotos.position));
    const photoIds = photos.map((p) => p.uploadId);
    return { ...row, photoIds, firstPhotoId: photoIds[0] ?? null };
  });
}
