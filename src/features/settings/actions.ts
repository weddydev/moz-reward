"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import {
  findPostcode,
  readSettingsPage,
  removeGalleryPhoto,
  removeShopPhoto,
  reorderGalleryPhotos,
  saveBusinessDetails,
  saveClosures,
  saveHours,
  saveLocation,
  saveNotificationPrefs,
  saveProfile,
  saveSocialLinks,
  saveQuickPicks,
} from "@/server/services/shop-settings";
import { saveShopTaxNumber } from "@/server/services/shop-tax-number";
import {
  businessInput,
  closuresInput,
  galleryOrderInput,
  galleryRemoveInput,
  hoursInput,
  locationInput,
  notificationsInput,
  photoRemoveInput,
  postcodeInput,
  profileInput,
  socialLinksInput,
  quickPicksInput,
  shopOnlyInput,
  taxNumberInput,
} from "./input";

/**
 * The Settings page's actions (P2-05, PRODUCT §14). Owner only: requireShopRole(['owner']) from the session, the
 * service's own role check, then RLS and `shops_team_guard` (0046) in the database. Staff, other shops and admins
 * are refused (an admin edits a shop through P2-12's view-as-shop). Each write is audited and drops the landing
 * cache after its commit.
 */

const OWNER = ["owner"] as const;
const owner = ({ shopId }: { shopId: string }, p: Parameters<typeof requireShopRole>[2]) =>
  requireShopRole(shopId, [...OWNER], p);
/** Saves are small and human-paced; this only stops a runaway client. */
const SAVE_LIMIT = { max: 60, windowSec: 60 * 10, failMode: "closed" } as const;

export const settingsPageAction = defineAction({
  name: "settings.page",
  input: shopOnlyInput,
  authorize: owner,
  rateLimit: { max: 120, windowSec: 60, failMode: "open" },
  handler: (_input, scope) => readSettingsPage(scope),
});

export const saveProfileAction = defineAction({
  name: "settings.profile",
  input: profileInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ shopId: _s, ...input }, scope, { ip }) => saveProfile(scope, { ...input, ip }),
});

export const findPostcodeAction = defineAction({
  name: "settings.postcode",
  input: postcodeInput,
  authorize: owner,
  // Each miss can reach postcodes.io (cached a day); the owner types a postcode a handful of times.
  rateLimit: { max: 30, windowSec: 60 * 10, failMode: "closed" },
  handler: ({ postcode }, scope) => findPostcode(scope, postcode),
});

export const saveLocationAction = defineAction({
  name: "settings.location",
  input: locationInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ shopId: _s, ...input }, scope, { ip }) => saveLocation(scope, { ...input, ip }),
});

export const saveBusinessAction = defineAction({
  name: "settings.business",
  input: businessInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ googlePlaceId, vatNumber }, scope, { ip }) =>
    saveBusinessDetails(scope, { googlePlaceId, vatNumber, ip }),
});

/** Outside the UK only (IC-5): the shop's tax number, for its invoices. */
export const saveTaxNumberAction = defineAction({
  name: "settings.tax-number",
  input: taxNumberInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ taxNumber }, scope, { ip }) =>
    saveShopTaxNumber(scope, { shopId: scope.shopId, taxNumber, ip }),
});

export const saveSocialLinksAction = defineAction({
  name: "settings.social",
  input: socialLinksInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ links }, scope, { ip }) => saveSocialLinks(scope, { links, ip }),
});

export const saveQuickPicksAction = defineAction({
  name: "settings.quick-picks",
  input: quickPicksInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ picks }, scope, { ip }) => saveQuickPicks(scope, { picks, ip }),
});

export const saveHoursAction = defineAction({
  name: "settings.hours",
  input: hoursInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ rows }, scope, { ip }) => saveHours(scope, { rows, ip }),
});

export const saveClosuresAction = defineAction({
  name: "settings.closures",
  input: closuresInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ rows }, scope, { ip }) => saveClosures(scope, { rows, ip }),
});

export const saveNotificationsAction = defineAction({
  name: "settings.notifications",
  input: notificationsInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ shopId: _s, ...prefs }, scope, { ip }) =>
    saveNotificationPrefs(scope, { ...prefs, ip }),
});

export const reorderGalleryAction = defineAction({
  name: "settings.gallery-order",
  input: galleryOrderInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ ids }, scope, { ip }) => reorderGalleryPhotos(scope, { ids, ip }),
});

export const removeGalleryPhotoAction = defineAction({
  name: "settings.gallery-remove",
  input: galleryRemoveInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ galleryId }, scope, { ip }) => removeGalleryPhoto(scope, { galleryId, ip }),
});

export const removeShopPhotoAction = defineAction({
  name: "settings.photo-remove",
  input: photoRemoveInput,
  authorize: owner,
  rateLimit: SAVE_LIMIT,
  handler: ({ which }, scope, { ip }) => removeShopPhoto(scope, { which, ip }),
});
