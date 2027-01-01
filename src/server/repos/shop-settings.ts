import "server-only";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import type { QuickPick } from "@/lib/requests";
import type { ClosureInput, HoursInput } from "@/lib/shop-settings";
import type { UploadVariant } from "@/lib/uploads";
import type { ShopScope, ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { shopClosures, shopGallery, shopHours, shops, uploads } from "@/server/db/schema";
import { type Executor, inShop, withScope } from "./_base";
import { ownerShopNameSql } from "./weekly-owner-emails";

/**
 * Shop settings reads and writes (P2-05, PRODUCT §14). Every function runs inside the caller's scoped transaction
 * (`transaction(scope, …)`): RLS and `shops_team_guard` (0046) limit the owner to their own shop's owner-writable
 * columns. The landing page caches these rows, so the caller (src/server/services/shop-settings.ts) drops the cache
 * after its commit (shop-landing.test.ts guard).
 */

const shopId = (scope: ShopReadScope): ShopId => scope.shopId as ShopId;

export type SettingsShopRow = {
  shopCode: string;
  name: string;
  tradingName: string | null;
  category: string;
  description: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  town: string | null;
  postcode: string | null;
  /** DI-01: the shop's country code (set at approval; the settings rules follow it). */
  country: CountryCode;
  location: LngLat | null;
  googlePlaceId: string | null;
  vatNumber: string | null;
  quickPicks: QuickPick[];
  socialLinks: Record<string, string>;
  logoUrl: string | null;
  coverUrl: string | null;
  status: string;
  notifyRequests: boolean;
  notifyOwnerApprovals: boolean;
  notifyFeedback: boolean;
  weeklyEmail: boolean;
};

export async function readSettingsShop(
  scope: ShopReadScope,
  tx: Transaction,
): Promise<SettingsShopRow | null> {
  const [row] = await tx
    .select({
      shopCode: shops.shopCode,
      name: shops.name,
      tradingName: shops.tradingName,
      category: shops.category,
      description: shops.description,
      phone: shops.phone,
      addressLine1: shops.addressLine1,
      addressLine2: shops.addressLine2,
      town: shops.town,
      postcode: shops.postcode,
      country: shops.country,
      location: shops.location,
      googlePlaceId: shops.googlePlaceId,
      vatNumber: shops.vatNumber,
      quickPicks: shops.quickPicks,
      socialLinks: shops.socialLinks,
      logoUrl: shops.logoUrl,
      coverUrl: shops.coverUrl,
      status: shops.status,
      notifyRequests: shops.notifyRequests,
      notifyOwnerApprovals: shops.notifyOwnerApprovals,
      notifyFeedback: shops.notifyFeedback,
      weeklyEmail: shops.weeklyEmail,
    })
    .from(shops)
    .where(eq(shops.id, shopId(scope)));
  return row ?? null;
}

export type HoursRowOut = { weekday: number; opens: string; closes: string };

/** "HH:MM" as the editor sends it (Postgres prints `time` as HH:MM:SS; `24:00:00` stays `24:00`). */
const hhmm = (t: string): string => t.slice(0, 5);

export async function readHours(scope: ShopReadScope, tx: Transaction): Promise<HoursRowOut[]> {
  const rows = await tx
    .select({ weekday: shopHours.weekday, opens: shopHours.opens, closes: shopHours.closes })
    .from(shopHours)
    .where(inShop(shopHours.shopId, scope))
    .orderBy(asc(shopHours.weekday), asc(shopHours.opens));
  return rows.map((r) => ({ weekday: r.weekday, opens: hhmm(r.opens), closes: hhmm(r.closes) }));
}

/** Today's and later closures (past ones are history and stay as they were). */
export async function readUpcomingClosures(
  scope: ShopReadScope,
  today: string,
  tx: Transaction,
): Promise<{ date: string; note: string | null }[]> {
  return tx
    .select({ date: shopClosures.date, note: shopClosures.note })
    .from(shopClosures)
    .where(inShop(shopClosures.shopId, scope, gte(shopClosures.date, today)))
    .orderBy(asc(shopClosures.date));
}

export type GalleryRowOut = {
  id: string;
  uploadId: string;
  position: number;
  variants: UploadVariant[];
};

export async function readGallery(scope: ShopReadScope, tx: Transaction): Promise<GalleryRowOut[]> {
  const rows = await tx
    .select({
      id: shopGallery.id,
      uploadId: shopGallery.uploadId,
      position: shopGallery.position,
      variants: uploads.variants,
    })
    .from(shopGallery)
    .innerJoin(uploads, eq(uploads.id, shopGallery.uploadId))
    .where(inShop(shopGallery.shopId, scope))
    .orderBy(asc(shopGallery.position));
  return rows.map((r) => ({ ...r, variants: r.variants ?? [] }));
}

/** Locks the shop row (settings writes are serialised per shop) and returns its code and social links as they stand. */
export async function lockSettingsShop(
  scope: ShopScope,
  tx: Transaction,
): Promise<{ shopCode: string; socialLinks: unknown } | null> {
  const [row] = await tx
    .select({ shopCode: shops.shopCode, socialLinks: shops.socialLinks })
    .from(shops)
    .where(eq(shops.id, shopId(scope)))
    .for("update");
  return row ?? null;
}

/** Whether the shop has a Google Place ID: without one no customer is offered "Post on Google" (PRODUCT §7). */
export async function hasGooglePlace(scope: ShopReadScope): Promise<boolean> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ placeId: shops.googlePlaceId })
      .from(shops)
      .where(eq(shops.id, shopId(scope))),
  );
  return Boolean(row?.placeId);
}

/**
 * The profile fields as the Settings form shows them (empty text for none), read inside the save's transaction after
 * `lockSettingsShop`: the stale-tab check compares them with what the form was loaded with (P4-10, FOLLOWUPS L130).
 */
/**
 * DI-01 (security design check M3): the shop's country, read from its row for the settings rules (location, profile
 * phone). Never taken from the client. A shop the scope can't see reads as the UK; the save then finds no row.
 */
export async function readShopCountry(
  scope: ShopReadScope,
  tx?: Transaction,
): Promise<CountryCode> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ country: shops.country })
        .from(shops)
        .where(eq(shops.id, shopId(scope))),
    tx,
  );
  return row?.country ?? "GB";
}

export async function readProfileFields(
  scope: ShopScope,
  tx: Transaction,
): Promise<ProfileFields | null> {
  const [row] = await tx
    .select({
      name: shops.name,
      tradingName: shops.tradingName,
      category: shops.category,
      description: shops.description,
      phone: shops.phone,
    })
    .from(shops)
    .where(eq(shops.id, shopId(scope)));
  return row ? profileFieldsOf(row) : null;
}

/** The form's view of stored profile values (`null` → empty text). */
export function profileFieldsOf(row: {
  name: string;
  tradingName: string | null;
  category: string;
  description: string | null;
  phone: string | null;
}): ProfileFields {
  return {
    name: row.name,
    tradingName: row.tradingName ?? "",
    category: row.category,
    description: row.description ?? "",
    phone: row.phone ?? "",
  };
}

export type ProfileFields = {
  name: string;
  tradingName: string;
  category: string;
  description: string;
  phone: string;
};

/**
 * The weekly email one-click unsubscribe (plan weekly-unsubscribe §5): locks the shop row and reads the toggle with the
 * caller's live role in this shop (`app_shop_role()`: an active staff row, now). No row: not in the shop any more
 * (RLS: `shops_own_update` needs `app_in_shop()` for FOR UPDATE).
 */
export async function lockWeeklyEmailShop(
  scope: ShopScope,
  tx: Transaction,
): Promise<{
  shopCode: string;
  weeklyEmail: boolean;
  weeklyEmailEnabledAt: Date | null;
  liveRole: string | null;
} | null> {
  const [row] = await tx
    .select({
      shopCode: shops.shopCode,
      weeklyEmail: shops.weeklyEmail,
      weeklyEmailEnabledAt: shops.weeklyEmailEnabledAt,
      liveRole: sql<string | null>`public.app_shop_role()`,
    })
    .from(shops)
    .where(eq(shops.id, shopId(scope)))
    .for("update");
  return row ?? null;
}

/**
 * The unsubscribe confirm page's shop name (as the weekly email names it: trading name, else the legal name) and when
 * the email was last turned back on, only while the caller is its owner now; else null.
 */
export async function readWeeklyEmailShopName(
  scope: ShopScope,
  q: Executor,
): Promise<{ name: string; weeklyEmail: boolean; weeklyEmailEnabledAt: Date | null } | null> {
  const [row] = await q
    .select({
      name: ownerShopNameSql(shops.tradingName, shops.name),
      weeklyEmail: shops.weeklyEmail,
      weeklyEmailEnabledAt: shops.weeklyEmailEnabledAt,
      liveRole: sql<string | null>`public.app_shop_role()`,
    })
    .from(shops)
    .where(eq(shops.id, shopId(scope)))
    .limit(1);
  return row?.liveRole === "owner"
    ? {
        name: row.name,
        weeklyEmail: row.weeklyEmail,
        weeklyEmailEnabledAt: row.weeklyEmailEnabledAt,
      }
    : null;
}

export type ShopSettingsPatch = Partial<{
  name: string;
  tradingName: string | null;
  category: string;
  description: string | null;
  phone: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  town: string | null;
  postcode: string | null;
  location: LngLat | null;
  googlePlaceId: string | null;
  vatNumber: string | null;
  quickPicks: QuickPick[];
  socialLinks: Record<string, string>;
  notifyRequests: boolean;
  notifyOwnerApprovals: boolean;
  notifyFeedback: boolean;
  weeklyEmail: boolean;
}>;

export async function updateShopSettings(
  scope: ShopScope,
  patch: ShopSettingsPatch,
  tx: Transaction,
): Promise<void> {
  await tx
    .update(shops)
    .set(patch)
    .where(eq(shops.id, shopId(scope)));
}

/** The week's hours are saved as a whole: every row replaced in one transaction. */
export async function replaceHours(
  scope: ShopScope,
  rows: readonly HoursInput[],
  tx: Transaction,
): Promise<void> {
  await tx.delete(shopHours).where(inShop(shopHours.shopId, scope));
  if (rows.length === 0) return;
  await tx.insert(shopHours).values(
    rows.map((r) => ({
      shopId: scope.shopId,
      weekday: r.weekday,
      opens: r.opens,
      closes: r.closes,
    })),
  );
}

/** Replaces today's and later closures; past ones are kept. */
export async function replaceUpcomingClosures(
  scope: ShopScope,
  rows: readonly ClosureInput[],
  today: string,
  tx: Transaction,
): Promise<void> {
  await tx
    .delete(shopClosures)
    .where(inShop(shopClosures.shopId, scope, gte(shopClosures.date, today)));
  if (rows.length === 0) return;
  await tx
    .insert(shopClosures)
    .values(
      rows.map((r) => ({ shopId: scope.shopId, date: r.date, note: r.note?.trim() || null })),
    );
}

/**
 * Reorders the gallery to `ids` (every current row, each once). Positions swap inside the transaction: the
 * (shop, position) uniqueness is DEFERRABLE (0044). Returns false when `ids` isn't exactly the current set.
 */
export async function reorderGallery(
  scope: ShopScope,
  ids: readonly string[],
  tx: Transaction,
): Promise<boolean> {
  await tx.execute(sql`SET CONSTRAINTS shop_gallery_shop_position_uq DEFERRED`);
  const current = await tx
    .select({ id: shopGallery.id })
    .from(shopGallery)
    .where(inShop(shopGallery.shopId, scope))
    .for("update");
  const have = new Set(current.map((r) => r.id));
  if (
    ids.length !== have.size ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !have.has(id))
  )
    return false;
  for (const [position, id] of ids.entries()) {
    await tx
      .update(shopGallery)
      .set({ position })
      .where(inShop(shopGallery.shopId, scope, eq(shopGallery.id, id)));
  }
  return true;
}

/** Removes one gallery photo; returns its upload id (the caller releases it) or null when there's no such row. */
export async function deleteGalleryRow(
  scope: ShopScope,
  id: string,
  tx: Transaction,
): Promise<string | null> {
  const [row] = await tx
    .delete(shopGallery)
    .where(inShop(shopGallery.shopId, scope, eq(shopGallery.id, id)))
    .returning({ uploadId: shopGallery.uploadId });
  return row?.uploadId ?? null;
}

/** Clears the live logo or cover (URL and upload together, the only change the guard allows); returns the old upload. */
export async function clearShopPhoto(
  scope: ShopScope,
  which: "logo" | "cover",
  tx: Transaction,
): Promise<string | null> {
  const column = which === "logo" ? shops.logoUploadId : shops.coverUploadId;
  const [before] = await tx
    .select({ uploadId: column })
    .from(shops)
    .where(eq(shops.id, shopId(scope)))
    .for("update");
  if (!before?.uploadId) {
    // A demo or admin-set URL with no upload behind it is cleared too.
    await tx
      .update(shops)
      .set(which === "logo" ? { logoUrl: null } : { coverUrl: null })
      .where(eq(shops.id, shopId(scope)));
    return null;
  }
  await tx
    .update(shops)
    .set(
      which === "logo"
        ? { logoUrl: null, logoUploadId: null }
        : { coverUrl: null, coverUploadId: null },
    )
    .where(eq(shops.id, shopId(scope)));
  return before.uploadId;
}

/** A shop photo no longer in use: the sweep deletes its files (the guard checks nothing still points at it). */
export async function releaseShopUploads(
  scope: ShopScope,
  ids: readonly string[],
  tx: Transaction,
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(uploads)
    .set({ releasedAt: sql`now()` })
    .where(
      and(
        eq(uploads.shopId, scope.shopId),
        inArray(uploads.id, [...ids]),
        sql`${uploads.releasedAt} IS NULL`,
      ),
    );
}
