import "server-only";
import {
  ACTIVE_LISTINGS_MAX,
  type ListingStatus,
  type SellerType,
} from "@/lib/marketplace/listing-fields";
import type { Currency } from "@/lib/money";
import { listingPreviewPath } from "@/lib/uploads";
import { requireMarketCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import type { CustomerScope } from "@/server/authz/scope";
import { isAppError } from "@/server/errors";
import {
  type OwnListingRow,
  readOwnListingForEdit,
  readOwnListings,
  readSellerStanding,
} from "@/server/repos/listings";
import { readOwnSuspension } from "@/server/repos/moderation";

/**
 * The seller's own listings (P4-01 step G2): My listings, the sell form's standing and the edit form's starting
 * values. Every read is the caller's own rows only (`ownedBy` + RLS `listings_own_*`); another customer's listing id
 * reads as missing. Photos are shown to the owner through the streamed preview route (`listingPreviewPath`): a
 * listing's photos reach the CDN only while it is live (plan §9 MUST 6). The sealed contact number is never read.
 */

export type OwnListing = {
  id: string;
  status: ListingStatus;
  title: string;
  pricePence: number;
  currency: Currency;
  category: string;
  areaLabel: string;
  sellerType: SellerType;
  businessName: string | null;
  postedAt: string;
  expiresAt: string;
  endedAt: string | null;
  version: number;
  /** P4-03: the seller hid their number (My listings' switch, the edit form's checkbox). */
  phoneHidden: boolean;
  /** The owner's preview of the first photo, or null without one. */
  photoUrl: string | null;
};

const toOwn = (r: OwnListingRow): OwnListing => ({
  id: r.id,
  status: r.status,
  title: r.title,
  pricePence: r.pricePence,
  currency: r.currency,
  category: r.category,
  areaLabel: r.areaLabel,
  sellerType: r.sellerType,
  businessName: r.businessName,
  postedAt: r.createdAt.toISOString(),
  expiresAt: r.expiresAt.toISOString(),
  endedAt: r.endedAt?.toISOString() ?? null,
  version: r.version,
  phoneHidden: r.contactPhoneHidden,
  photoUrl: r.firstPhotoId ? listingPreviewPath(r.firstPhotoId) : null,
});

/** Counts towards the 3 (the database's rule): live or waiting for review, and not yet expired. */
export const countsTowardsLimit = (
  l: { status: ListingStatus; expiresAt: string },
  now: number,
): boolean =>
  (l.status === "active" || l.status === "pending_review") && Date.parse(l.expiresAt) > now;

export async function loadMyListings(scope: CustomerScope): Promise<OwnListing[]> {
  return (await readOwnListings(scope)).map(toOwn);
}

/** What the sell form needs before it shows: may this customer sell now, and how many of the 3 are in use. */
export type SellStanding = {
  /** 18+ confirmed (PRODUCT §13; the confirmation itself is P4-03's). */
  adult: boolean;
  /** Admin-blocked or erased: the form isn't offered. */
  barred: boolean;
  activeCount: number;
  activeMax: number;
  /** P4-04 (C-218): suspended from the Marketplace, and the action whose appeal page explains it. */
  suspension: { actionId: string } | null;
};

export async function loadSellStanding(
  scope: CustomerScope,
  now: Date = new Date(),
): Promise<SellStanding> {
  const [standing, own, suspension] = await Promise.all([
    readSellerStanding(scope),
    readOwnListings(scope),
    readOwnSuspension(scope),
  ]);
  return {
    adult: standing.adult,
    barred: standing.blocked || standing.erased,
    activeCount: own.map(toOwn).filter((l) => countsTowardsLimit(l, now.getTime())).length,
    activeMax: ACTIVE_LISTINGS_MAX,
    suspension: suspension ? { actionId: suspension.actionId } : null,
  };
}

/** The edit form's starting values (never the number: the form keeps the sealed one unless a new one is typed). */
export type ListingEditorValues = OwnListing & {
  description: string;
  businessAddress: string | null;
  photos: { uploadId: string; url: string }[];
};

/** The caller's own open listing for the edit form; null when it isn't theirs, is gone, or can't change any more. */
export async function loadListingEditor(
  scope: CustomerScope,
  listingId: string,
): Promise<ListingEditorValues | null> {
  const row = await readOwnListingForEdit(scope, listingId);
  if (!row || (row.status !== "active" && row.status !== "pending_review")) return null;
  if (row.currency !== "GBP") return null; // IC-4: hidden, so it can only be deleted
  return {
    ...toOwn(row),
    description: row.description,
    businessAddress: row.businessAddress,
    photos: row.photoIds.map((uploadId) => ({ uploadId, url: listingPreviewPath(uploadId) })),
  };
}

/**
 * The seller's scope for a Market page that sells (the sell form, an edit, My listings), or null for a staff or admin
 * account, which can't sell (DECISIONS 10 Dec step C (1)); the page says so instead of failing.
 */
export async function marketSellerScope(p: Principal | null): Promise<CustomerScope | null> {
  try {
    return await requireMarketCustomer(p);
  } catch (err) {
    if (isAppError(err) && err.code === "FORBIDDEN") return null;
    throw err;
  }
}
