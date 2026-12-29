import "server-only";
import { randomInt } from "node:crypto";
import type { CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import { newId } from "@/lib/id";
import {
  ACTIVE_LISTINGS_MAX,
  contactPhoneAllowed,
  currencyAllowed,
  LISTING_MESSAGES,
  type ListingEditInput,
  type ListingInput,
  type ListingPhoneHiddenInput,
  type ListingStatus,
} from "@/lib/marketplace/listing";
import { listingText, matcherFor } from "@/lib/moderation/matcher";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { lookupOutcode } from "@/server/integrations/postcodes";
import { transaction } from "@/server/repos/_base";
import {
  closeOwnListing,
  ensureSellerRow,
  insertOwnListing,
  type ListingWritten,
  lockOwnListing,
  type OwnListingForChange,
  readOwnListingUploads,
  readSellerStanding,
  renewOwnListing,
  replaceOwnListingPhotos,
  setOwnListingPhoneHidden,
  updateOwnListingContent,
} from "@/server/repos/listings";
import { sealField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { isMarketplaceCategory, readSetting } from "./content-settings";
import { bumpMarketFeed } from "./listing-feed-cache";
import { DAILY_LISTINGS_USED_UP, takeDailyListing } from "./listing-limits";
import { queueListingPhotoSync } from "./listing-photos";

/**
 * Listings service (P4-01 plan §4, §6, §9; step D): create, edit, renew, mark sold, delete. Each action calls
 * `requireMarketplaceCustomer` first (flag, then a customer account). Walls in order: the form's schema
 * (`listingInput`), the category against the content setting, the area's district against the postcode provider
 * (before the transaction: no network inside it), today's allowance (Redis, fail closed), then in one transaction the
 * seller's standing (admin block, erasure, 18+), the photos (own, ready, not in use), and the database's own walls
 * (`listing_admit`: 3 active, 10 today, 18+; `listings_guard`: transitions; the photo and upload guards). Every
 * change that can move a photo in or out of public view writes `images:listing-photos` in its transaction.
 * The contact number is sealed under the field key ring, bound to the listing's id; it is never logged, audited or
 * returned (moz_app can't even read it back).
 */

export const LISTING_ERRORS = {
  activeLimit: `You can have ${String(ACTIVE_LISTINGS_MAX)} active listings. End one or mark it sold to post another.`,
  adult: "Please confirm you're 18 or over to sell on the Market.",
  account: "Your account can't post on the Market right now.",
  category: "Choose one of the Market categories.",
  districtUnknown: "We couldn't find that postcode district. Check it, or use your town instead.",
  /** A price in another currency (DI-03): a seller with no UK postcode district. */
  areaUnknownAbroad: "We couldn't find that area. Please use the name of your town instead.",
  areaUnavailable: "We couldn't check that area just now. Please try again in a minute.",
  photoNotYours: "One of these photos isn't yours to use.",
  photoUploading: "A photo is still uploading. Wait for it to finish, then try again.",
  photoUnusable: "One of your photos couldn't be used. Remove it and add another.",
  photoInUse: "One of these photos is already on another listing.",
  stale: "This listing changed elsewhere. Reload to see the latest, then try again.",
  closed: "This listing has ended, so it can't be changed.",
  currencyFixed: "A listing keeps the currency it was posted in. Reload the page and try again.",
  notLive: "Only a live listing can be renewed or marked sold. This one is waiting for review.",
  suspended:
    "Your Market account is suspended, so you can't post, edit or renew listings. You can still end them or mark them sold.",
} as const;

export type ListingChangeResult = {
  listingId: string;
  status: ListingStatus;
  expiresAt: string;
  version: number;
  phoneHidden: boolean;
};

const result = (row: ListingWritten): ListingChangeResult => ({
  listingId: row.id,
  status: row.status,
  expiresAt: row.expiresAt.toISOString(),
  version: row.version,
  phoneHidden: row.contactPhoneHidden,
});

const OPEN: readonly ListingStatus[] = ["pending_review", "active"];

/** 12 characters of lower-case Crockford base32 (60 random bits): the seller profile's address (§9 MUST 7). */
const SELLER_CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const newSellerCode = (): string =>
  Array.from({ length: 12 }, () =>
    SELLER_CODE_ALPHABET.charAt(randomInt(SELLER_CODE_ALPHABET.length)),
  ).join("");

const fieldError = (field: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [field]: [message] });

/** The category is one in force now, and a district has a centre (else the listing could never be found nearby). */
async function checkPlace(input: {
  category: string;
  area: { district: string | null };
  currency?: ListingInput["currency"];
}): Promise<LngLat | null> {
  if (!(await isMarketplaceCategory(input.category)))
    throw fieldError("category", LISTING_ERRORS.category);
  if (!input.area.district) return null;
  const found = await lookupOutcode(input.area.district);
  if (found.kind === "unavailable")
    throw new AppError("UNAVAILABLE", LISTING_ERRORS.areaUnavailable);
  if (found.kind === "not_found")
    throw fieldError(
      "area",
      (input.currency ?? "GBP") === "GBP"
        ? LISTING_ERRORS.districtUnknown
        : LISTING_ERRORS.areaUnknownAbroad,
    );
  return { lng: found.centre.lng, lat: found.centre.lat };
}

/** With only the UK on, a listing has a UK number and a price in pounds; the form only offers what is allowed. */
const UK_ONLY: readonly CountryCode[] = ["GB"];

/**
 * DI-03: the currency a new listing asks for and the number it gives, against the countries this request may use
 * (`countries`, decided by the server from SHOP_COUNTRIES). A tampered form is refused under the field's own name.
 */
function checkCountries(
  input: { currency?: ListingInput["currency"]; phone?: string | undefined },
  countries: readonly CountryCode[],
  o: { creating: boolean },
): void {
  if (o.creating && !currencyAllowed(input.currency ?? "GBP", countries))
    throw fieldError("currency", LISTING_MESSAGES.currency);
  if (input.phone !== undefined && !contactPhoneAllowed(input.phone, countries))
    throw fieldError("phone", LISTING_MESSAGES.phone);
}

/**
 * Admin-blocked or erased accounts can't create, edit or renew; nor can a seller suspended from the marketplace
 * (P4-04, C-218), who may still hide or show the number (`suspendedMay`), end a listing or mark it sold. The database
 * refuses the same (`listing_admit`, `listings_guard`: constraint `listings_suspended`).
 */
async function assertMaySell(
  scope: CustomerScope,
  tx: Transaction,
  o: { creating: boolean; suspendedMay?: boolean },
): Promise<void> {
  const standing = await readSellerStanding(scope, tx);
  if (standing.blocked || standing.erased) throw new AppError("FORBIDDEN", LISTING_ERRORS.account);
  if (standing.suspended && !o.suspendedMay)
    throw new AppError("FORBIDDEN", LISTING_ERRORS.suspended);
  if (o.creating && !standing.adult) throw new AppError("FORBIDDEN", LISTING_ERRORS.adult);
  if (o.creating && !standing.hasSellerRow) await ensureSellerRow(scope, newSellerCode, tx);
}

/**
 * The photos a create or edit names: each must be the caller's own `listing` upload, processed and not released;
 * one not already on this listing must also be unattached and fresh. Another user's id is FORBIDDEN (nothing is
 * attached: the whole transaction stops).
 */
async function checkPhotos(
  scope: CustomerScope,
  photoIds: readonly string[],
  current: readonly string[],
  tx: Transaction,
): Promise<void> {
  if (photoIds.length === 0) return;
  const own = new Map((await readOwnListingUploads(scope, photoIds, tx)).map((u) => [u.id, u]));
  for (const id of photoIds) {
    const u = own.get(id);
    if (!u) throw new AppError("FORBIDDEN", LISTING_ERRORS.photoNotYours);
    if (u.status === "issued" || u.status === "submitted")
      throw fieldError("photoIds", LISTING_ERRORS.photoUploading);
    if (u.status !== "ready" || u.released)
      throw fieldError("photoIds", LISTING_ERRORS.photoUnusable);
    if (current.includes(id)) continue;
    if (u.attached) throw fieldError("photoIds", LISTING_ERRORS.photoInUse);
    if (!u.fresh) throw fieldError("photoIds", LISTING_ERRORS.photoUnusable);
  }
}

/** The database's refusals, in the form's words (anything else is unexpected and re-thrown). Exported for tests. */
export function mapListingError(err: unknown): unknown {
  const { code, constraint } = pgError(err);
  if (code === PG.CHECK_VIOLATION && constraint === "listings_active_limit")
    return new AppError("LIMIT_REACHED", LISTING_ERRORS.activeLimit);
  if (code === PG.CHECK_VIOLATION && constraint === "listings_daily_limit")
    return new AppError("RATE_LIMITED", DAILY_LISTINGS_USED_UP);
  if (code === PG.INSUFFICIENT_PRIVILEGE && constraint === "listings_adult_required")
    return new AppError("FORBIDDEN", LISTING_ERRORS.adult);
  if (code === PG.INSUFFICIENT_PRIVILEGE && constraint === "listings_suspended")
    return new AppError("FORBIDDEN", LISTING_ERRORS.suspended);
  if (code === PG.INSUFFICIENT_PRIVILEGE && constraint === "listing_photos_upload_owner")
    return new AppError("FORBIDDEN", LISTING_ERRORS.photoNotYours);
  if (code === PG.UNIQUE_VIOLATION && constraint === "listing_photos_uploadId_unique")
    return fieldError("photoIds", LISTING_ERRORS.photoInUse);
  return err;
}

async function inTransaction<T>(
  scope: CustomerScope,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  let out: T;
  try {
    out = await transaction(scope, fn);
  } catch (err) {
    throw mapListingError(err);
  }
  // After the commit: visitors' cached Market pages (60 s) stop showing the old state at once (step E).
  await bumpMarketFeed();
  return out;
}

function sealPhone(listingId: string, e164: string): { enc: string; keyId: string } {
  // A missing or broken key ring throws here (fail closed: nothing is written; the error names no number).
  const sealed = sealField(fieldKeyring(), e164, listingPhoneContext(listingId));
  return { enc: sealed.ciphertext, keyId: sealed.keyId };
}

const contentOf = (input: ListingInput | ListingEditInput, areaPoint: LngLat | null) => ({
  title: input.title,
  description: input.description,
  pricePence: input.pricePence,
  category: input.category,
  areaLabel: input.area.label,
  areaDistrict: input.area.district,
  areaPoint,
  sellerType: input.sellerType,
  businessName: input.business?.name ?? null,
  businessAddress: input.business?.address ?? null,
});

/**
 * P4-04 (plan §3, §4.1; C-212): the prohibited keywords and contact details in a title and description, with the
 * lists in force (content settings, read before the transaction). Null when clean. The seller never sees the terms:
 * a hit only holds the listing for review ("Under review").
 */
async function heldTermsOf(title: string, description: string): Promise<string[] | null> {
  const [terms, allowed] = await Promise.all([
    readSetting("prohibited_keywords"),
    readSetting("allowed_keyword_exceptions"),
  ]);
  const hits = matcherFor(terms, allowed).match(listingText(title, description));
  return hits.length > 0 ? hits : null;
}

/**
 * A new listing (screen 11). Its first status is the database's: the seller's first 3 ever wait for review, later
 * ones go live. `now` is injectable for the daily count's London-day tests.
 */
export async function createListing(
  scope: CustomerScope,
  input: ListingInput,
  now: Date = new Date(),
  countries: readonly CountryCode[] = UK_ONLY,
): Promise<ListingChangeResult> {
  checkCountries(input, countries, { creating: true });
  const areaPoint = await checkPlace(input);
  const heldTerms = await heldTermsOf(input.title, input.description);
  const id = newId();
  const phone = sealPhone(id, input.phone);
  const slot = await takeDailyListing(scope.userId, now);
  try {
    return await inTransaction(scope, async (tx) => {
      await assertMaySell(scope, tx, { creating: true });
      await checkPhotos(scope, input.photoIds, [], tx);
      const row = await insertOwnListing(
        scope,
        {
          id,
          ...contentOf(input, areaPoint),
          currency: input.currency ?? "GBP",
          contactPhoneEnc: phone.enc,
          contactPhoneKeyId: phone.keyId,
          contactPhoneHidden: input.phoneHidden,
          heldTerms,
        },
        tx,
      );
      await setPhotos(scope, id, [], input.photoIds, tx);
      return result(row);
    });
  } catch (err) {
    await slot.giveBack();
    throw err;
  }
}

/** Rows, attach and release for a photo change, and the public-copy job for every photo before and after. */
async function setPhotos(
  scope: CustomerScope,
  listingId: string,
  before: readonly string[],
  after: readonly string[],
  tx: Transaction,
): Promise<void> {
  if (before.length === 0 && after.length === 0) return;
  const attach = after.filter((id) => !before.includes(id));
  const release = before.filter((id) => !after.includes(id));
  await replaceOwnListingPhotos(scope, listingId, after, { attach, release }, tx);
  await queueListingPhotoSync(scope, tx, [...before, ...after]);
}

/** The caller's open listing, locked; another customer's id, or a missing one, is NOT_FOUND (no hint either way). */
async function lockOpen(
  scope: CustomerScope,
  listingId: string,
  tx: Transaction,
): Promise<OwnListingForChange> {
  const row = await lockOwnListing(scope, listingId, tx);
  if (!row) throw new AppError("NOT_FOUND");
  if (!OPEN.includes(row.status)) throw new AppError("CONFLICT", LISTING_ERRORS.closed);
  return row;
}

/**
 * An edit from the version the form read; a stale tab's save is refused with "changed elsewhere". A changed title or
 * description is checked again (C-212b): a hit holds even a live listing for review, and a listing already under
 * review is reviewed on its new text (the queue item's version rises, so a decision on the old text is refused).
 */
export async function editListing(
  scope: CustomerScope,
  input: ListingEditInput,
  countries: readonly CountryCode[] = UK_ONLY,
): Promise<ListingChangeResult> {
  checkCountries(input, countries, { creating: false });
  const areaPoint = await checkPlace(input);
  const terms = await heldTermsOf(input.title, input.description);
  const phone = input.phone === undefined ? null : sealPhone(input.listingId, input.phone);
  return inTransaction(scope, async (tx) => {
    await assertMaySell(scope, tx, { creating: false });
    const current = await lockOpen(scope, input.listingId, tx);
    if (current.version !== input.version) throw new AppError("CONFLICT", LISTING_ERRORS.stale);
    // DI-03: the price was checked against the currency the form named, so it must be the listing's own.
    if (current.currency !== (input.currency ?? "GBP"))
      throw new AppError("CONFLICT", LISTING_ERRORS.currencyFixed);
    await checkPhotos(scope, input.photoIds, current.photoIds, tx);
    const textChanged = current.title !== input.title || current.description !== input.description;
    const row = await updateOwnListingContent(
      scope,
      input.listingId,
      input.version,
      {
        ...contentOf(input, areaPoint),
        contactPhone: phone,
        heldTerms: textChanged ? terms : null,
      },
      tx,
    );
    await setPhotos(scope, input.listingId, current.photoIds, input.photoIds, tx);
    // The guard takes a hide/show change on its own (version unchanged), so it is a second update in this transaction.
    if (input.phoneHidden === undefined || input.phoneHidden === row.contactPhoneHidden)
      return result(row);
    return result(await setOwnListingPhoneHidden(scope, input.listingId, input.phoneHidden, tx));
  });
}

/**
 * P4-03 (plan §5.1): hide or show the number on one of the caller's open listings. Same walls as an edit (admin-blocked
 * or erased → FORBIDDEN; another customer's or a missing listing → NOT_FOUND; sold, ended or removed → CONFLICT); the
 * version stays, so an open edit form isn't made stale. The next reveal sees it at once (the definer reads the
 * column). Asking for the state it already has changes nothing.
 */
export async function setListingPhoneHidden(
  scope: CustomerScope,
  input: ListingPhoneHiddenInput,
): Promise<ListingChangeResult> {
  return inTransaction(scope, async (tx) => {
    await assertMaySell(scope, tx, { creating: false, suspendedMay: true });
    const current = await lockOpen(scope, input.listingId, tx);
    if (current.contactPhoneHidden === input.hidden) return result(current);
    return result(await setOwnListingPhoneHidden(scope, input.listingId, input.hidden, tx));
  });
}

/** Renew: 30 more days from now, a live listing only; an expired one comes back only under the 3-active wall. */
export async function renewListing(
  scope: CustomerScope,
  listingId: string,
): Promise<ListingChangeResult> {
  return inTransaction(scope, async (tx) => {
    await assertMaySell(scope, tx, { creating: false });
    const current = await lockOpen(scope, listingId, tx);
    if (current.status !== "active") throw new AppError("CONFLICT", LISTING_ERRORS.notLive);
    const row = await renewOwnListing(scope, listingId, tx);
    await queueListingPhotoSync(scope, tx, current.photoIds);
    return result(row);
  });
}

/** Mark sold: a live listing leaves the Market at once (its public photos are removed by the job). */
export async function markListingSold(
  scope: CustomerScope,
  listingId: string,
): Promise<ListingChangeResult> {
  return close(scope, listingId, "sold");
}

/**
 * Delete (soft, DECISIONS 10 Dec (6)): the listing ends now and leaves every view; the row, its photos and the sealed
 * number are purged 30 days later by retention. Deleting one already sold or ended changes nothing.
 */
export async function deleteListing(
  scope: CustomerScope,
  listingId: string,
): Promise<ListingChangeResult> {
  return close(scope, listingId, "ended");
}

async function close(
  scope: CustomerScope,
  listingId: string,
  status: "sold" | "ended",
): Promise<ListingChangeResult> {
  return inTransaction(scope, async (tx) => {
    const current = await lockOwnListing(scope, listingId, tx);
    if (!current) throw new AppError("NOT_FOUND");
    if (!OPEN.includes(current.status)) {
      if (status === "ended" && current.status !== "removed") return result(current);
      throw new AppError("CONFLICT", LISTING_ERRORS.closed);
    }
    if (status === "sold" && current.status !== "active")
      throw new AppError("CONFLICT", LISTING_ERRORS.notLive);
    const row = await closeOwnListing(scope, listingId, status, tx);
    await queueListingPhotoSync(scope, tx, current.photoIds);
    return result(row);
  });
}
