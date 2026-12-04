import "server-only";
import { and, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import type { OfferAudience, OfferKind, OfferSegment, OfferStatus } from "@/lib/offers/rules";
import type { UploadStatus, UploadVariant } from "@/lib/uploads";
import type { ShopReadScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { offers, shops, uploads } from "@/server/db/schema";
import { inShop, withScope } from "./_base";

/**
 * Offers and Daily Drops (P3-04, migration 0065). The web side only: the scoped shop's team reads (an admin viewing
 * the shop too); the owner, or staff with `can_manage_offers`, write (RLS `offers_manage_*` + `offers_guard`).
 * Every lookup also names the scoped shop, so another shop's id is NOT_FOUND before RLS is even asked.
 */

export type OfferRecord = {
  id: string;
  shopId: string;
  kind: OfferKind;
  status: OfferStatus;
  title: string;
  description: string;
  terms: string | null;
  bannerUploadId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  localDate: string | null;
  audience: OfferAudience;
  audienceSegment: OfferSegment | null;
  ageRestricted: boolean;
  claimsPerCustomer: number;
  stockLimit: number | null;
  claimedCount: number;
  notify: boolean;
  endedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const RECORD = {
  id: offers.id,
  shopId: offers.shopId,
  kind: offers.kind,
  status: offers.status,
  title: offers.title,
  description: offers.description,
  terms: offers.terms,
  bannerUploadId: offers.bannerUploadId,
  startsAt: offers.startsAt,
  endsAt: offers.endsAt,
  localDate: offers.localDate,
  /** Never `private` here: the reads below leave private offers out (PUBLIC_OFFERS). */
  audience: sql<OfferAudience>`${offers.audience}`,
  audienceSegment: sql<OfferSegment | null>`${offers.audienceSegment}`,
  ageRestricted: offers.ageRestricted,
  claimsPerCustomer: offers.claimsPerCustomer,
  stockLimit: offers.stockLimit,
  claimedCount: offers.claimedCount,
  notify: offers.notify,
  endedAt: offers.endedAt,
  createdBy: offers.createdBy,
  createdAt: offers.createdAt,
  updatedAt: offers.updatedAt,
};

/** A private offer (P3-06) is sent once from a customer or segment; the Offers page and its editor never open it. */
const PUBLIC_OFFERS = ne(offers.audience, "private");

/** The columns a create or an edit sets (kind only on create; the guard keeps it fixed). */
export type OfferFields = {
  title: string;
  description: string;
  terms: string | null;
  bannerUploadId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  audience: OfferAudience;
  audienceSegment: OfferSegment | null;
  ageRestricted: boolean;
  claimsPerCustomer: number;
  stockLimit: number | null;
  notify: boolean;
};

/** May the caller create, edit and end this shop's offers? Read live (`app_can_manage_offers`, 0065). */
export async function canManageOffers(scope: ShopScope, tx?: Transaction): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) => q.execute<{ ok: boolean }>(sql`SELECT app_can_manage_offers() AS ok`),
    tx,
  );
  return [...rows][0]?.ok === true;
}

export async function insertOffer(
  scope: ShopScope,
  row: OfferFields & { id: string; kind: OfferKind },
  tx: Transaction,
): Promise<OfferRecord> {
  const [created] = await withScope(
    scope,
    (q) =>
      q
        .insert(offers)
        .values({ ...row, shopId: scope.shopId, status: "draft", createdBy: scope.userId })
        .returning(RECORD),
    tx,
  );
  if (!created) throw new Error("insertOffer: no row");
  return created;
}

/** One offer of the scoped shop, locked for the caller's transaction; null when it isn't this shop's. */
export async function lockOffer(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<OfferRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(offers)
        .where(inShop(offers.shopId, scope, eq(offers.id, id), PUBLIC_OFFERS))
        .for("update")
        .limit(1),
    tx,
  );
  return row ?? null;
}

export async function updateOfferRow(
  scope: ShopScope,
  id: string,
  set: Partial<OfferFields & { status: "live" | "ended"; endedAt: Date }>,
  tx: Transaction,
): Promise<OfferRecord> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .update(offers)
        .set(set)
        .where(inShop(offers.shopId, scope, eq(offers.id, id)))
        .returning(RECORD),
    tx,
  );
  if (!row) throw new Error("updateOfferRow: the locked offer is gone");
  return row;
}

export async function deleteDraftRow(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .delete(offers)
        .where(inShop(offers.shopId, scope, eq(offers.id, id), eq(offers.status, "draft")))
        .returning({ id: offers.id }),
    tx,
  );
  return rows.length === 1;
}

/** One offer of the shop (team, or an admin viewing it). */
export async function readOffer(
  scope: ShopReadScope,
  id: string,
  tx?: Transaction,
): Promise<OfferRecord | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(offers)
        .where(inShop(offers.shopId, scope, eq(offers.id, id), PUBLIC_OFFERS))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** The shop's offers, newest first (the Offers page; at most `limit`). */
export async function listOffers(
  scope: ShopReadScope,
  limit: number,
  tx?: Transaction,
): Promise<OfferRecord[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(offers)
        .where(inShop(offers.shopId, scope, PUBLIC_OFFERS))
        .orderBy(desc(offers.createdAt), desc(offers.id))
        .limit(limit),
    tx,
  );
}

/** The shop's published Drops on or after a UK date (Re-post and "today's Drop" checks). */
export async function dropsSince(
  scope: ShopReadScope,
  fromDate: string,
  tx?: Transaction,
): Promise<OfferRecord[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select(RECORD)
        .from(offers)
        .where(
          inShop(
            offers.shopId,
            scope,
            eq(offers.kind, "daily_drop"),
            gte(offers.localDate, fromDate),
          ),
        )
        .orderBy(desc(offers.localDate)),
    tx,
  );
}

export type BannerState = {
  status: UploadStatus;
  attached: boolean;
  released: boolean;
};

/** The scoped shop's `offer_banner` upload as the offer form needs it; null when it isn't one. */
export async function readOfferBanner(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<BannerState | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          status: uploads.status,
          attached: sql<boolean>`${uploads.attachedAt} IS NOT NULL`,
          released: sql<boolean>`${uploads.releasedAt} IS NOT NULL`,
        })
        .from(uploads)
        .where(
          and(
            eq(uploads.id, id),
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "offer_banner"),
          ),
        )
        .limit(1),
    tx,
  );
  return row ?? null;
}

/**
 * Attaches a fresh banner to the offer save running in `tx` (ready, never attached or released, processed within
 * the last 20 hours: the sweep removes never-attached images after 24 h). A banner already attached (a Re-post
 * shares its source's) needs nothing. The 0065 uploads guard checks the same.
 */
export async function attachOfferBanner(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(uploads)
        .set({ attachedAt: sql`now()` })
        .where(
          and(
            eq(uploads.id, id),
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "offer_banner"),
            eq(uploads.status, "ready"),
            isNull(uploads.attachedAt),
            isNull(uploads.releasedAt),
            sql`${uploads.processedAt} > now() - interval '20 hours'`,
          ),
        )
        .returning({ id: uploads.id }),
    tx,
  );
  return rows.length === 1;
}

export type BannerRow = {
  id: string;
  status: UploadStatus;
  variants: UploadVariant[] | null;
  /** A rendered banner's spec (unparsed; the builder re-validates it), null for an own upload. */
  renderSpec: unknown;
};

/** The shop's `offer_banner` uploads among `ids` (the Offers pages' banner pictures and the builder's reopen). */
export async function readBanners(
  scope: ShopReadScope,
  ids: readonly string[],
  tx?: Transaction,
): Promise<BannerRow[]> {
  if (ids.length === 0) return [];
  return withScope(
    scope,
    (q) =>
      q
        .select({
          id: uploads.id,
          status: uploads.status,
          variants: uploads.variants,
          renderSpec: uploads.renderSpec,
        })
        .from(uploads)
        .where(
          and(
            inArray(uploads.id, [...ids]),
            eq(uploads.shopId, scope.shopId),
            eq(uploads.purpose, "offer_banner"),
          ),
        ),
    tx,
  );
}

export type OfferShop = {
  name: string;
  logoUrl: string | null;
  town: string | null;
  category: string;
};

/** The shop as customers see it on an offer (the builder's phone preview). */
export async function readOfferShop(
  scope: ShopReadScope,
  tx?: Transaction,
): Promise<OfferShop | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          name: sql<string>`coalesce(${shops.tradingName}, ${shops.name})`,
          logoUrl: shops.logoUrl,
          town: shops.town,
          category: shops.category,
        })
        .from(shops)
        .where(inShop(shops.id, scope))
        .limit(1),
    tx,
  );
  return row ?? null;
}
