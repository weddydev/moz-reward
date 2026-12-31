import "server-only";
import { parseShopId } from "@/lib/brand";
import { closureRedeemUntil } from "@/lib/shop-admin";
import { shopDate } from "@/lib/time";
import type { SystemScope, TenantScope } from "@/server/authz/scope";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { currentMemberIdsPage, readShopForAction } from "@/server/repos/admin-shops";
import { notify } from "./notify";

/** Members notified per transaction (notify's cap). */
export const CLOSING_PAGE = 100;

export type ShopClosingResult =
  { sent: number } | { skipped: "not-admin" | "not-closed" | "too-late" };

/**
 * `notifications:shop-closing` (P2-12, PRODUCT §15 / §19 "shop closes"): queued by the admin owner who closed the
 * shop, after the closure committed. Every current member gets one in-app `shop_closing` notice with the last
 * day their rewards there still redeem; pages of 100 in their own transactions, ids derived from
 * `shop-closing:<shop>` and the closing time, so a retry or a second run sends nothing twice. A shop that isn't
 * closed (never, or a test that moved it back) sends nothing, and neither does a run after the last redeem day.
 *
 * `producer` is the scope the outbox row was written with (its insert checks the live role), so only an admin owner's
 * closure gets here. The reading and sending run as `system` (minted in jobs/handlers.ts): that admin may be demoted or
 * removed before or during the run, and the members must be told all the same. With no row-level security behind it,
 * the closed check on the one shop is the wall.
 */
export async function sendShopClosingNotices(
  payload: { shopId: string },
  producer: TenantScope,
  system: SystemScope,
): Promise<ShopClosingResult> {
  if (producer.kind !== "admin" || producer.role !== "owner") {
    log().warn(
      { shopId: payload.shopId, scope: producer.kind },
      "closing notices: not an admin owner",
    );
    return { skipped: "not-admin" };
  }
  const shopId = parseShopId(payload.shopId);
  if (!shopId) return { skipped: "not-closed" };
  // admin-scope: the one shop that admin closed, read before its members are notified
  const shop = await transaction(system, (tx) => readShopForAction(system, tx, shopId));
  if (shop?.status !== "closed" || !shop.closedAt) return { skipped: "not-closed" };
  const redeemUntil = closureRedeemUntil(shop.closedAt);
  if (redeemUntil <= new Date()) {
    log().warn({ shopId }, "closing notices: the last redeem day has passed, nothing sent");
    return { skipped: "too-late" };
  }
  const notice = {
    type: "shop_closing" as const,
    shopId: shop.id,
    payload: { shopId: shop.id, redeemUntil: shopDate(redeemUntil, shop.country) },
    dedupe: { key: `shop-closing:${shop.id}`, createdAt: shop.closedAt },
  };
  let after: string | null = null;
  let sent = 0;
  for (;;) {
    const page: string[] = await transaction(system, async (tx) => {
      // admin-scope: one closed shop's members, a page at a time
      const ids = await currentMemberIdsPage(system, tx, {
        shopId: shop.id,
        after,
        limit: CLOSING_PAGE,
      });
      await notify(system, tx, ids, notice);
      return ids;
    });
    sent += page.length;
    if (page.length < CLOSING_PAGE) return { sent };
    after = page.at(-1) ?? null;
  }
}
