import "server-only";
import { cache } from "react";
import type { ShopId } from "@/lib/brand";
import type { CustomerScope } from "@/server/authz";
import { readOwnMemberShop } from "@/server/repos/memberships";
import { findJoinableShopCode, type ShopLandingData } from "@/server/repos/shops";
import { loadShopLandingFor } from "./shop-landing";

/**
 * The reads that decide what `/shops/[id]` shows, once per request: the page and its tab title share them (W6).
 * Both must pass the same `scope` object (React's `cache` compares arguments by identity).
 */
export const readPageShop = cache(readOwnMemberShop);

/** A shop that is taking members, for a customer who isn't one: its code and public profile; else null. */
export const readJoinableShop = cache(
  async (
    scope: CustomerScope,
    shopId: ShopId,
  ): Promise<{ code: string; landing: Extract<ShopLandingData, { kind: "live" }> } | null> => {
    const code = await findJoinableShopCode(scope, shopId);
    const landing = code ? await loadShopLandingFor(scope, code) : null;
    return code && landing?.kind === "live" ? { code, landing } : null;
  },
);

/** The shop's name for the tab, or null where the page answers "not found": the title gives no more than the page. */
export async function shopPageTitle(scope: CustomerScope, shopId: ShopId): Promise<string | null> {
  const own = await readPageShop(scope, shopId);
  if (own) return own.name;
  return (await readJoinableShop(scope, shopId))?.landing.shop.name ?? null;
}
