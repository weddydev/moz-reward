import "server-only";
import { type CountryCode, normalisePostalCode, pinInCountry } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";
import { currencyOf } from "@/lib/money";
import { outsideUkMessages, PIN_REQUIRED } from "@/lib/registration";
import type { QuickPick } from "@/lib/requests";
import {
  type ClosureInput,
  type HoursInput,
  isPremiumPhone,
  normaliseVatNumber,
  PREMIUM_PHONE_MESSAGE,
  type ProfileInput,
  validateClosures,
  validateHours,
  validatePin,
  validatePlaceId,
  validateProfile,
  validateQuickPicks,
} from "@/lib/shop-settings";
import {
  readSocialLinks,
  SOCIAL_MESSAGES,
  SOCIAL_NETWORKS,
  type SocialLinks,
  validateSocialLinks,
} from "@/lib/social-links";
import { londonDate } from "@/lib/time";
import { readsAsOwner, type ShopReadScope, type ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { lookupPostcode, normalisePostcode } from "@/server/integrations/postcodes";
import { transaction } from "@/server/repos/_base";
import {
  clearShopPhoto,
  deleteGalleryRow,
  type GalleryRowOut,
  type HoursRowOut,
  lockSettingsShop,
  profileFieldsOf,
  type ProfileFields,
  readGallery,
  readHours,
  readProfileFields,
  readShopCountry,
  readSettingsShop,
  readUpcomingClosures,
  releaseShopUploads,
  reorderGallery,
  replaceHours,
  replaceUpcomingClosures,
  type SettingsShopRow,
  updateShopSettings,
} from "@/server/repos/shop-settings";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";
import { invalidateShopLanding } from "./shop-landing";

/**
 * Shop Settings (P2-05, PRODUCT §14). Owner only: the action authorises `requireShopRole(['owner'])`, each function
 * refuses any other role again, and RLS + `shops_team_guard` (0046) are the database's wall. Every write validates
 * first (nothing saved on any failure), runs in one transaction with its audit row, and drops the shop's cached
 * landing page after the commit. The shop's photos themselves arrive through the upload pipeline
 * (src/server/services/uploads.ts → images job); here they are only reordered or removed.
 */

export const SETTINGS_MESSAGES = {
  name: "Enter your shop's name (up to 80 characters).",
  tradingName: "Keep the trading name to 80 characters.",
  category: "Choose a category from the list.",
  description: "Keep the description to 500 characters.",
  phone: "Enter a UK phone number, for example 020 7946 0018.",
  postcode: "Enter a full UK postcode, for example NW1 7JR.",
  postcodeNotFound: "We couldn't find that postcode. Check it and try again.",
  /** Only when there is no pin to keep: with a pin, a save goes ahead without the lookup. */
  postcodeDown: "We can't look up postcodes right now. Try again in a few minutes.",
  pinOutsideUk: "The pin must be in the UK.",
  pinTooFar: "The pin is more than 2 km from the postcode. Check the postcode or move the pin.",
  addressLine1: "Enter the first line of the address (up to 100 characters).",
  addressPart: "Keep each address line to 100 characters.",
  placeId: "That doesn't look like a Google Place ID. Copy it from the Place ID finder.",
  vat: "That isn't a valid UK VAT number. It looks like GB123456789.",
  quickPicksTooMany: "You can have up to 8 quick picks.",
  quickPickInvalid:
    "Each quick pick needs a name (up to 40 characters) and, if set, a price above £0.",
  quickPickDuplicate: "Two quick picks have the same name.",
  hoursInvalid: "Check the opening and closing times.",
  hoursOverlap: "Two opening times overlap.",
  hoursTooMany: "A day can have up to 3 opening times.",
  closureInvalid: "Check the closure date and keep the note to 120 characters.",
  closurePast: "A closure can't be in the past.",
  closureDuplicate: "That day is already in your closures.",
  closureTooMany: "You can list up to 60 closures.",
  galleryChanged: "Your gallery changed in another window. Reload to see it.",
} as const;

const DAY_NAMES = [
  "",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const ADDRESS_MAX = 100;

function ownerOnly(scope: ShopScope): void {
  if (scope.role !== "owner") throw new AppError("FORBIDDEN");
}

const invalid = (field: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [field]: [message] });

/** One settings write: owner check, locked shop row, the change + audit in one transaction, then the cache drop. */
async function write<T>(
  scope: ShopScope,
  fn: (tx: Transaction, stored: { socialLinks: unknown }) => Promise<T>,
): Promise<T> {
  ownerOnly(scope);
  const { shopCode, out } = await transaction(scope, async (tx) => {
    const locked = await lockSettingsShop(scope, tx);
    if (!locked) throw new AppError("NOT_FOUND");
    // P2-10: a restricted (or suspended/closed) shop's dashboard is read-only (PRODUCT §15).
    await assertPlanAllows(scope, tx, "dashboard-edit");
    return { shopCode: locked.shopCode, out: await fn(tx, locked) };
  });
  await invalidateShopLanding(shopCode);
  return out;
}

// ── Read ────────────────────────────────────────────────────────────────────────────────────────────────────

export type SettingsPageData = {
  shop: SettingsShopRow;
  hours: HoursRowOut[];
  closures: { date: string; note: string | null }[];
  gallery: GalleryRowOut[];
  today: string;
};

export async function readSettingsPage(
  scope: ShopReadScope,
  now = new Date(),
): Promise<SettingsPageData> {
  if (!readsAsOwner(scope)) throw new AppError("FORBIDDEN");
  const today = londonDate(now);
  return transaction(scope, async (tx) => {
    const shop = await readSettingsShop(scope, tx);
    if (!shop) throw new AppError("NOT_FOUND");
    const [hours, closures, gallery] = [
      await readHours(scope, tx),
      await readUpcomingClosures(scope, today, tx),
      await readGallery(scope, tx),
    ];
    return { shop, hours, closures, gallery, today };
  });
}

// ── Profile ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A stale tab's Profile save (P4-10, FOLLOWUPS L130): nothing is written; the page is reloaded first. */
export const PROFILE_CHANGED_MESSAGE =
  "Your profile was changed somewhere else (another tab or device). Reload the page to see it, then save again.";

/**
 * `expected` is the profile the form was loaded with (or its last save's answer): when the stored profile differs,
 * another tab or device saved meanwhile and this save would silently undo it, so it is refused with CONFLICT
 * (checked under the shop row's lock). The answer is the saved profile, the base of the form's next save.
 */
export async function saveProfile(
  scope: ShopScope,
  input: ProfileInput & { expected?: ProfileFields; ip: string },
): Promise<{ saved: true; profile: ProfileFields }> {
  ownerOnly(scope);
  const country = await readShopCountry(scope);
  const checked = validateProfile(input, country);
  if (!checked.ok) {
    throw invalid(
      checked.field,
      checked.field === "phone" && country !== "GB"
        ? outsideUkMessages(country).phone
        : SETTINGS_MESSAGES[checked.field],
    );
  }
  if (checked.value.phone !== null && isPremiumPhone(checked.value.phone))
    throw invalid("phone", PREMIUM_PHONE_MESSAGE);
  const expected = input.expected;
  return write(scope, async (tx) => {
    if (expected) {
      const current = await readProfileFields(scope, tx);
      if (!current || !sameProfile(current, expected)) {
        throw new AppError("CONFLICT", PROFILE_CHANGED_MESSAGE);
      }
    }
    await updateShopSettings(scope, checked.value, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.profile",
      entity: "shops",
      entityId: scope.shopId,
      meta: {
        category: checked.value.category,
        hasDescription: checked.value.description !== null,
      },
      ip: input.ip,
    });
    return { saved: true as const, profile: profileFieldsOf(checked.value) };
  });
}

function sameProfile(a: ProfileFields, b: ProfileFields): boolean {
  return (
    a.name === b.name &&
    a.tradingName === b.tradingName &&
    a.category === b.category &&
    a.description === b.description &&
    a.phone === b.phone
  );
}

// ── Location ────────────────────────────────────────────────────────────────────────────────────────────────

export type PostcodeAnswer =
  | { kind: "found"; postcode: string; centre: LngLat }
  | { kind: "not_found" | "invalid" | "unavailable" };

/** The map's starting point for a postcode (the form calls this as the owner types; cached a day, 3 s timeout). */
export async function findPostcode(scope: ShopScope, postcode: string): Promise<PostcodeAnswer> {
  ownerOnly(scope);
  const r = await lookupPostcode(postcode);
  if (r.kind !== "found") return { kind: r.kind };
  return {
    kind: "found",
    postcode: r.result.postcode,
    centre: { lat: r.result.lat, lng: r.result.lng },
  };
}

export type LocationInput = {
  addressLine1: string;
  addressLine2: string;
  town: string;
  postcode: string;
  /** The owner's pin; null = the postcode's centre. */
  pin: LngLat | null;
};

/**
 * Address + map pin. The postcode is looked up before the transaction (a network call never holds the row lock).
 * Found → the pin must be within 2 km of it (or is its centre). Unavailable → the owner's pin stands on its own,
 * inside the UK; without a pin there is nothing to place, so it asks for one.
 */
export async function saveLocation(
  scope: ShopScope,
  input: LocationInput & { ip: string },
): Promise<{ saved: true; location: LngLat }> {
  ownerOnly(scope);
  const line1 = input.addressLine1.trim().replace(/\s+/g, " ");
  const line2 = input.addressLine2.trim().replace(/\s+/g, " ");
  const town = input.town.trim().replace(/\s+/g, " ");
  if (line1 === "" || line1.length > ADDRESS_MAX)
    throw invalid("addressLine1", SETTINGS_MESSAGES.addressLine1);
  if (line2.length > ADDRESS_MAX) throw invalid("addressLine2", SETTINGS_MESSAGES.addressPart);
  if (town.length > ADDRESS_MAX) throw invalid("town", SETTINGS_MESSAGES.addressPart);
  const country = await readShopCountry(scope);
  if (country !== "GB")
    return saveLocationOutsideUk(scope, { ...input, line1, line2, town, country });
  const postcode = normalisePostcode(input.postcode);
  if (!postcode) throw invalid("postcode", SETTINGS_MESSAGES.postcode);

  const lookup = await lookupPostcode(postcode);
  if (lookup.kind === "invalid") throw invalid("postcode", SETTINGS_MESSAGES.postcode);
  if (lookup.kind === "not_found") throw invalid("postcode", SETTINGS_MESSAGES.postcodeNotFound);
  const centre =
    lookup.kind === "found" ? { lat: lookup.result.lat, lng: lookup.result.lng } : null;
  const location = input.pin ?? centre;
  if (!location) throw invalid("pin", SETTINGS_MESSAGES.postcodeDown);
  const pin = validatePin(location, centre);
  if (!pin.ok)
    throw invalid(
      "pin",
      pin.error === "pin_too_far" ? SETTINGS_MESSAGES.pinTooFar : SETTINGS_MESSAGES.pinOutsideUk,
    );

  return write(scope, async (tx) => {
    await updateShopSettings(
      scope,
      {
        addressLine1: line1,
        addressLine2: line2 || null,
        town: town || null,
        postcode: lookup.kind === "found" ? lookup.result.postcode : postcode,
        location,
      },
      tx,
    );
    await audit(tx, {
      actor: scope,
      action: "shop.settings.location",
      entity: "shops",
      entityId: scope.shopId,
      meta: { pinMoved: input.pin !== null, lookup: lookup.kind },
      ip: input.ip,
    });
    return { saved: true as const, location };
  });
}

/**
 * DI-01: a shop outside the UK. No postcodes.io: the postal code is optional (the country's shape when
 * typed) and the pin, required, must be inside the country. The country comes from the shop's row.
 */
async function saveLocationOutsideUk(
  scope: ShopScope,
  input: LocationInput & {
    ip: string;
    line1: string;
    line2: string;
    town: string;
    country: Exclude<CountryCode, "GB">;
  },
): Promise<{ saved: true; location: LngLat }> {
  const words = outsideUkMessages(input.country);
  const typed = input.postcode.trim();
  const postcode = typed === "" ? null : normalisePostalCode(typed, input.country);
  if (typed !== "" && !postcode) throw invalid("postcode", words.postcode);
  const location = input.pin;
  if (!location) throw invalid("pin", PIN_REQUIRED);
  if (!pinInCountry(location, input.country)) throw invalid("pin", words.pinOutside);

  return write(scope, async (tx) => {
    await updateShopSettings(
      scope,
      {
        addressLine1: input.line1,
        addressLine2: input.line2 || null,
        town: input.town || null,
        postcode,
        location,
      },
      tx,
    );
    await audit(tx, {
      actor: scope,
      action: "shop.settings.location",
      entity: "shops",
      entityId: scope.shopId,
      meta: { pinMoved: true, lookup: "none", country: input.country },
      ip: input.ip,
    });
    return { saved: true as const, location };
  });
}

// ── Google Place ID + VAT ───────────────────────────────────────────────────────────────────────────────────

export async function saveBusinessDetails(
  scope: ShopScope,
  input: { googlePlaceId: string; vatNumber: string; ip: string },
): Promise<{ saved: true }> {
  ownerOnly(scope);
  const placeId = validatePlaceId(input.googlePlaceId);
  if (!placeId.ok) throw invalid("googlePlaceId", SETTINGS_MESSAGES.placeId);
  // The number is printed on customers' receipts, and only a UK shop has one (IC-5, H3): abroad the field isn't shown,
  // so an old value the form sends back is dropped, not refused.
  const uk = (await readShopCountry(scope)) === "GB";
  const vat = normaliseVatNumber(uk ? input.vatNumber : "", { allowEmpty: true });
  if (!vat.ok) throw invalid("vatNumber", SETTINGS_MESSAGES.vat);
  return write(scope, async (tx) => {
    await updateShopSettings(scope, { googlePlaceId: placeId.value, vatNumber: vat.value }, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.business",
      entity: "shops",
      entityId: scope.shopId,
      meta: { hasPlaceId: placeId.value !== null, hasVat: vat.value !== null },
      ip: input.ip,
    });
    return { saved: true as const };
  });
}

// ── Social links ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * fix-qa-1212 Visitor 3: the shop's social links. Only the networks sent change (a blank one removes that link): a
 * Settings tab opened before an admin took a link off doesn't put it back (P5-14). Each is turned into the network's canonical https link or refused with that field named (`src/lib/social-links.ts`).
 */
export async function saveSocialLinks(
  scope: ShopScope,
  input: { links: Partial<Record<string, string>>; ip: string },
): Promise<{ saved: true; links: SocialLinks }> {
  ownerOnly(scope);
  const checked = validateSocialLinks(input.links);
  if (!checked.ok) throw invalid(checked.field, SOCIAL_MESSAGES[checked.field]);
  return write(scope, async (tx, stored) => {
    const before = readSocialLinks(stored.socialLinks);
    const links: SocialLinks = {};
    for (const network of SOCIAL_NETWORKS) {
      const link = (input.links[network] === undefined ? before : checked.value)[network];
      if (link) links[network] = link;
    }
    await updateShopSettings(scope, { socialLinks: links }, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.social",
      entity: "shops",
      entityId: scope.shopId,
      meta: { networks: Object.keys(links).sort() },
      ip: input.ip,
    });
    return { saved: true as const, links };
  });
}

// ── Quick picks ─────────────────────────────────────────────────────────────────────────────────────────────

export async function saveQuickPicks(
  scope: ShopScope,
  input: { picks: QuickPick[]; ip: string },
): Promise<{ saved: true; picks: QuickPick[] }> {
  ownerOnly(scope);
  const currency = currencyOf(await readShopCountry(scope));
  const checked = validateQuickPicks(input.picks, currency);
  if (!checked.ok)
    throw invalid(
      "picks",
      checked.error === "quick_picks_too_many"
        ? SETTINGS_MESSAGES.quickPicksTooMany
        : checked.error === "quick_pick_duplicate"
          ? SETTINGS_MESSAGES.quickPickDuplicate
          : currency === "GBP"
            ? SETTINGS_MESSAGES.quickPickInvalid
            : SETTINGS_MESSAGES.quickPickInvalid.replace("£0", "0"),
    );
  return write(scope, async (tx) => {
    await updateShopSettings(scope, { quickPicks: checked.value }, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.quick-picks",
      entity: "shops",
      entityId: scope.shopId,
      meta: { count: checked.value.length },
      ip: input.ip,
    });
    return { saved: true as const, picks: checked.value };
  });
}

// ── Hours + closures ────────────────────────────────────────────────────────────────────────────────────────

export async function saveHours(
  scope: ShopScope,
  input: { rows: HoursInput[]; ip: string },
): Promise<{ saved: true }> {
  ownerOnly(scope);
  const checked = validateHours(input.rows);
  if (!checked.ok) {
    const message =
      checked.error === "hours_overlap"
        ? SETTINGS_MESSAGES.hoursOverlap
        : checked.error === "hours_too_many"
          ? SETTINGS_MESSAGES.hoursTooMany
          : SETTINGS_MESSAGES.hoursInvalid;
    throw invalid(
      `day${String(checked.weekday)}`,
      `${DAY_NAMES[checked.weekday] ?? "A day"}: ${message}`,
    );
  }
  return write(scope, async (tx) => {
    await replaceHours(scope, input.rows, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.hours",
      entity: "shop_hours",
      entityId: scope.shopId,
      meta: {
        windows: input.rows.length,
        openDays: new Set(input.rows.map((r) => r.weekday)).size,
      },
      ip: input.ip,
    });
    return { saved: true as const };
  });
}

export async function saveClosures(
  scope: ShopScope,
  input: { rows: ClosureInput[]; ip: string },
  now = new Date(),
): Promise<{ saved: true }> {
  ownerOnly(scope);
  const today = londonDate(now);
  const checked = validateClosures(input.rows, today);
  if (!checked.ok) {
    const message = {
      closure_invalid: SETTINGS_MESSAGES.closureInvalid,
      closure_past: SETTINGS_MESSAGES.closurePast,
      closure_duplicate: SETTINGS_MESSAGES.closureDuplicate,
      closure_too_many: SETTINGS_MESSAGES.closureTooMany,
    }[checked.error];
    throw invalid("closures", message);
  }
  return write(scope, async (tx) => {
    await replaceUpcomingClosures(scope, input.rows, today, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.closures",
      entity: "shop_closures",
      entityId: scope.shopId,
      meta: { upcoming: input.rows.length },
      ip: input.ip,
    });
    return { saved: true as const };
  });
}

// ── Notifications ───────────────────────────────────────────────────────────────────────────────────────────

const NOTIFICATION_KEYS = [
  "notifyRequests",
  "notifyOwnerApprovals",
  "notifyFeedback",
  "weeklyEmail",
] as const;

/** The switches a save changes; the rest keep their stored values (P3-D close QA Q1). */
export type NotificationPrefs = {
  notifyRequests?: boolean | undefined;
  notifyOwnerApprovals?: boolean | undefined;
  notifyFeedback?: boolean | undefined;
  weeklyEmail?: boolean | undefined;
};

export async function saveNotificationPrefs(
  scope: ShopScope,
  input: NotificationPrefs & { ip: string },
): Promise<{ saved: true }> {
  ownerOnly(scope);
  const { ip, ...given } = input;
  // Only the switches given: a stale tab can't write back what it never changed (P3-D close QA Q1).
  const prefs: {
    notifyRequests?: boolean;
    notifyOwnerApprovals?: boolean;
    notifyFeedback?: boolean;
    weeklyEmail?: boolean;
  } = {};
  for (const key of NOTIFICATION_KEYS) {
    const v = given[key];
    if (typeof v === "boolean") prefs[key] = v;
  }
  if (Object.keys(prefs).length === 0) throw new AppError("VALIDATION", "Nothing to save.");
  return write(scope, async (tx) => {
    await updateShopSettings(scope, prefs, tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.notifications",
      entity: "shops",
      entityId: scope.shopId,
      // "weeklySummary", not "weeklyEmail": the audit scrubber blanks any key that mentions an email.
      meta: {
        requests: prefs.notifyRequests,
        ownerApprovals: prefs.notifyOwnerApprovals,
        feedback: prefs.notifyFeedback,
        weeklySummary: prefs.weeklyEmail,
      },
      ip,
    });
    return { saved: true as const };
  });
}

// ── Photos ──────────────────────────────────────────────────────────────────────────────────────────────────

export async function reorderGalleryPhotos(
  scope: ShopScope,
  input: { ids: string[]; ip: string },
): Promise<{ saved: true }> {
  return write(scope, async (tx) => {
    if (!(await reorderGallery(scope, input.ids, tx)))
      throw new AppError("CONFLICT", SETTINGS_MESSAGES.galleryChanged);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.gallery-order",
      entity: "shop_gallery",
      entityId: scope.shopId,
      meta: { count: input.ids.length },
      ip: input.ip,
    });
    return { saved: true as const };
  });
}

export async function removeGalleryPhoto(
  scope: ShopScope,
  input: { galleryId: string; ip: string },
): Promise<{ removed: true }> {
  return write(scope, async (tx) => {
    const uploadId = await deleteGalleryRow(scope, input.galleryId, tx);
    if (!uploadId) throw new AppError("NOT_FOUND");
    await releaseShopUploads(scope, [uploadId], tx);
    await audit(tx, {
      actor: scope,
      action: "shop.settings.gallery-remove",
      entity: "shop_gallery",
      entityId: input.galleryId,
      meta: { uploadId },
      ip: input.ip,
    });
    return { removed: true as const };
  });
}

export async function removeShopPhoto(
  scope: ShopScope,
  input: { which: "logo" | "cover"; ip: string },
): Promise<{ removed: true }> {
  return write(scope, async (tx) => {
    const uploadId = await clearShopPhoto(scope, input.which, tx);
    if (uploadId) await releaseShopUploads(scope, [uploadId], tx);
    await audit(tx, {
      actor: scope,
      action: input.which === "logo" ? "shop.settings.logo-remove" : "shop.settings.cover-remove",
      entity: "shops",
      entityId: scope.shopId,
      meta: { uploadId },
      ip: input.ip,
    });
    return { removed: true as const };
  });
}
