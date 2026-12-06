"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { ownShopCode } from "@/server/repos/loyalty";
import { saveHappyHours, saveProgramme } from "@/server/services/loyalty-programme";
import { invalidateShopLanding } from "@/server/services/shop-landing";
import { saveHappyHoursInput } from "./happy-hour-input";
import { saveProgrammeInput } from "./programme-input";

export type SaveLoyaltyResult =
  | { kind: "unchanged"; version: number }
  | { kind: "saved"; version: number; activeFrom: string; rewardsFrom: string; changes: string[] };

/**
 * Loyalty programme → Save (P1-05, PRODUCT §6, §14). Owner of the shop only (staff get 403 on the page and
 * FORBIDDEN here; RLS refuses their insert). Strict input; appends one immutable version in one transaction
 * with its audit row. Fails closed when Redis is down: the programme decides what members earn. The settings
 * page is dynamic; the form refreshes it after a save. A saved version drops the shop's cached landing page
 * after commit, so its reward preview (C-50) is never staler than the save.
 */
export const saveLoyaltyProgramme = defineAction({
  name: "loyalty.save",
  input: saveProgrammeInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner"], p),
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  audit: ({ shopId }, _scope, result: SaveLoyaltyResult) =>
    result.kind === "saved"
      ? {
          action: "loyalty_programme.save",
          entity: "shop",
          entityId: shopId,
          meta: { version: result.version, rewardsFrom: result.rewardsFrom },
        }
      : null,
  handler: async (
    { baseVersion, rules, rewardImageUploadId },
    scope,
    { tx, afterCommit },
  ): Promise<SaveLoyaltyResult> => {
    if (!tx) throw new Error("loyalty.save runs in a transaction");
    const result = await saveProgramme(scope, { baseVersion, rules, rewardImageUploadId }, tx);
    if (result.kind === "unchanged") return result;
    const shopCode = await ownShopCode(scope, tx);
    if (shopCode) afterCommit(() => invalidateShopLanding(shopCode));
    return {
      kind: "saved",
      version: result.version,
      activeFrom: result.activeFrom.toISOString(),
      rewardsFrom: result.rewardsFrom.toISOString(),
      changes: result.changes,
    };
  },
});

export type SaveHappyHoursActionResult =
  | { kind: "unchanged"; version: number }
  | { kind: "saved"; version: number; activeFrom: string; change: string };

/**
 * Loyalty programme → Happy hour → Save (P3-09, PRODUCT §10, §14). Owner only, as the programme save (staff get
 * FORBIDDEN; RLS refuses their insert). Appends a programme version with the new windows (or nothing when they are
 * the same), with its audit row. Fails closed when Redis is down: the windows decide what members earn. The landing
 * page shows no happy hour, so nothing cached is dropped; feed badges re-read the windows (60 s cache) and re-check
 * the time at render.
 */
export const saveHappyHoursAction = defineAction({
  name: "loyalty.happy-hours.save",
  input: saveHappyHoursInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner"], p),
  rateLimit: { max: 30, windowSec: 60 * 60, failMode: "closed" },
  audit: ({ shopId }, _scope, result: SaveHappyHoursActionResult) =>
    result.kind === "saved"
      ? {
          action: "loyalty_programme.happy_hours_save",
          entity: "shop",
          entityId: shopId,
          meta: { version: result.version },
        }
      : null,
  handler: async (
    { baseVersion, happyHours },
    scope,
    { tx },
  ): Promise<SaveHappyHoursActionResult> => {
    if (!tx) throw new Error("loyalty.happy-hours.save runs in a transaction");
    const result = await saveHappyHours(scope, { baseVersion, happyHours }, tx);
    if (result.kind === "unchanged") return result;
    return {
      kind: "saved",
      version: result.version,
      activeFrom: result.activeFrom.toISOString(),
      change: result.change,
    };
  },
});
