import "server-only";
import { parseShopId } from "@/lib/brand";
import { closureRedeemUntil } from "@/lib/shop-admin";
import { londonDate } from "@/lib/time";
import type { TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { currentMemberIdsPage, readShopForAction } from "@/server/repos/admin-shops";
import { notify } from "./notify";

/** Members notified per transaction (notify's cap). */
export const CLOSING_PAGE = 100;

export type ShopClosingResult = { sent: number } | { skipped: "not-admin" | "not-closed" };

/**
 * `notifications:shop-closing` (P2-12, PRODUCT §15 / §19 "shop closes"): runs as the admin owner who closed the
 * shop, after the closure committed. Every current member gets one in-app `shop_closing` notice with the last
 * day their rewards there still redeem; pages of 100 in their own transactions, ids derived from
 * `shop-closing:<shop>` and the closing time, so a retry or a second run sends nothing twice. A shop that isn't
 * closed (never, or a test that moved it back) sends nothing.
 */
export async function sendShopClosingNotices(
  payload: { shopId: string },
  scope: TenantScope,
): Promise<ShopClosingResult> {
  if (scope.kind !== "admin" || scope.role !== "owner") {
    log().warn(
      { shopId: payload.shopId, scope: scope.kind },
      "closing notices: not an admin owner",
    );
    return { skipped: "not-admin" };
  }
  const shopId = parseShopId(payload.shopId);
  if (!shopId) return { skipped: "not-closed" };
  // admin-scope: the one shop this admin closed, read before its members are notified
  const shop = await transaction(scope, (tx) => readShopForAction(scope, tx, shopId));
  if (shop?.status !== "closed" || !shop.closedAt) return { skipped: "not-closed" };
  const notice = {
    type: "shop_closing" as const,
    shopId: shop.id,
    payload: { shopId: shop.id, redeemUntil: londonDate(closureRedeemUntil(shop.closedAt)) },
    dedupe: { key: `shop-closing:${shop.id}`, createdAt: shop.closedAt },
  };
  let after: string | null = null;
  let sent = 0;
  for (;;) {
    const page: string[] = await transaction(scope, async (tx) => {
      // admin-scope: one closed shop's members, a page at a time
      const ids = await currentMemberIdsPage(scope, tx, {
        shopId: shop.id,
        after,
        limit: CLOSING_PAGE,
      });
      await notify(scope, tx, ids, notice);
      return ids;
    });
    sent += page.length;
    if (page.length < CLOSING_PAGE) return { sent };
    after = page.at(-1) ?? null;
  }
}
