import { vi } from "vitest";
import { newId } from "@/lib/id";
import { authzMatrix } from "./harness";

// Outside a request: no headers (signed out for getSession) and a cookie store that holds nothing.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const {
  findPostcodeAction,
  removeGalleryPhotoAction,
  removeShopPhotoAction,
  reorderGalleryAction,
  saveBusinessAction,
  saveClosuresAction,
  saveHoursAction,
  saveLocationAction,
  saveNotificationsAction,
  saveProfileAction,
  saveQuickPicksAction,
  saveSocialLinksAction,
  saveTaxNumberAction,
  settingsPageAction,
} = await import("@/features/settings/actions");

/**
 * P2-05: Settings is shop A's owners' only (PRODUCT §14: the owner's dashboard settings). Staff of shop A, the
 * other shop's team, customers and every admin role are refused (an admin edits a shop only through P2-12's
 * view-as-shop); an owner without MFA is refused by requireShopRole. A random gallery id lets an allowed owner
 * through to the scoped lookup (NOT_FOUND). What an allowed call does: tests/integration/shop-settings.test.ts.
 */
const OWNER = ["owner_own_shop"] as const;

authzMatrix("settingsPageAction", {
  allow: OWNER,
  run: (w) => settingsPageAction({ shopId: w.shopA.id }),
});

// P4-10 (FOLLOWUPS L130): `expected` is a profile the shop never had, so the allowed owner gets past the policy to
// the stale-tab check (CONFLICT); every other role is refused before it.
const STALE_PROFILE = {
  name: "A Name This Shop Never Had",
  tradingName: "",
  category: "cafe",
  description: "",
  phone: "",
};

authzMatrix("saveProfileAction", {
  allow: OWNER,
  allowCodes: ["CONFLICT"],
  run: (w) =>
    saveProfileAction({
      shopId: w.shopA.id,
      name: "Authz Matrix Shop",
      tradingName: "",
      category: "cafe",
      description: "",
      phone: "",
      expected: STALE_PROFILE,
    }),
});

authzMatrix("findPostcodeAction", {
  allow: OWNER,
  run: (w) => findPostcodeAction({ shopId: w.shopA.id, postcode: "NW1 7JR" }),
});

authzMatrix("saveLocationAction", {
  allow: OWNER,
  run: (w) =>
    saveLocationAction({
      shopId: w.shopA.id,
      addressLine1: "1 Matrix Street",
      addressLine2: "",
      town: "London",
      postcode: "NW1 7JR",
      pin: null,
    }),
});

authzMatrix("saveBusinessAction", {
  allow: OWNER,
  run: (w) => saveBusinessAction({ shopId: w.shopA.id, googlePlaceId: "", vatNumber: "" }),
});

authzMatrix("saveTaxNumberAction", {
  // Shop A is in the UK, where a tax number is refused in words (VALIDATION): past the policy, nothing written.
  allow: OWNER,
  allowCodes: ["VALIDATION"],
  run: (w) => saveTaxNumberAction({ shopId: w.shopA.id, taxNumber: "" }),
});

authzMatrix("saveQuickPicksAction", {
  allow: OWNER,
  run: (w) =>
    saveQuickPicksAction({ shopId: w.shopA.id, picks: [{ label: "Tea", pricePence: 150 }] }),
});

authzMatrix("saveSocialLinksAction", {
  allow: OWNER,
  run: (w) => saveSocialLinksAction({ shopId: w.shopA.id, links: { instagram: "@matrix" } }),
});

authzMatrix("saveHoursAction", {
  allow: OWNER,
  run: (w) =>
    saveHoursAction({
      shopId: w.shopA.id,
      rows: [{ weekday: 1, opens: "09:00", closes: "17:00" }],
    }),
});

authzMatrix("saveClosuresAction", {
  allow: OWNER,
  run: (w) => saveClosuresAction({ shopId: w.shopA.id, rows: [] }),
});

authzMatrix("saveNotificationsAction", {
  allow: OWNER,
  run: (w) =>
    saveNotificationsAction({
      shopId: w.shopA.id,
      notifyRequests: true,
      notifyOwnerApprovals: true,
      notifyFeedback: true,
      weeklyEmail: true,
    }),
});

authzMatrix("reorderGalleryAction", {
  // Shop A has no gallery: an empty order is the whole (empty) set.
  allow: OWNER,
  run: (w) => reorderGalleryAction({ shopId: w.shopA.id, ids: [] }),
});

authzMatrix("removeGalleryPhotoAction", {
  allow: OWNER,
  allowCodes: ["NOT_FOUND"],
  run: (w) => removeGalleryPhotoAction({ shopId: w.shopA.id, galleryId: newId() }),
});

authzMatrix("removeShopPhotoAction", {
  allow: OWNER,
  run: (w) => removeShopPhotoAction({ shopId: w.shopA.id, which: "logo" }),
});
