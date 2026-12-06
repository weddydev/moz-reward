import "server-only";
import type { Portal } from "@/features/portal/routes";
import type { ShellProps } from "@/features/portal/shell/types";
import { portalLinks } from "@/features/portal/switcher";
import { ALL_SHOP_ROLES, type Principal, requireCustomer, requireShopRole } from "@/server/authz";
import { log, serializeError } from "@/server/log";
import { countFeedbackAlerts } from "@/server/repos/notifications";
import { countAwaitingOwner } from "@/server/repos/point-requests";
import { type ShopSummary, shopSummary } from "@/server/repos/shops";
import { countInboxUnread } from "@/server/services/notification-inbox";
import { REQUEST_TTL_MS } from "@/server/services/point-request-jobs";

/**
 * What a portal shell shows around the page (P0-12): the role switcher's portals and, in the shop portal,
 * the user's shops for the shop switcher, each read under its own membership's scope. Built by the group
 * layout after its gate allowed the request. Navigation only: every page still runs its own gate.
 */
async function memberShops(principal: Principal): Promise<ShopSummary[]> {
  const rows = await Promise.all(
    principal.shopRoles.map(async ({ shopId }) => {
      try {
        return await shopSummary(await requireShopRole(shopId, ALL_SHOP_ROLES, principal));
      } catch (err) {
        // A membership that can't be read is left out of the switcher; the gate is unaffected.
        log().warn({ err: serializeError(err), shopId }, "portal shell: shop summary unavailable");
        return null;
      }
    }),
  );
  return rows
    .filter((r): r is ShopSummary => r !== null)
    .sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
}

/**
 * The nav counts (route path → number): an owner sees how many requests wait for them on Requests (P1-12
 * "dashboard badge", code review M3), and everyone their own unread low-rating alerts on Feedback (P3-03); a customer
 * their unread notifications on Notifications (P3-07). Kept live
 * by the layout's shop stream (`router.refresh()` re-renders the layout). A read that fails shows no count; the page
 * is unaffected.
 */
async function navCounts(
  portal: Portal,
  gate: { principal: Principal | null; shopId?: string; role?: string; viewAs?: unknown },
): Promise<Record<string, number>> {
  const { principal, shopId } = gate;
  // P3-07: the customer rail's Notifications item counts the unread notices (the Wallet bell shows the same number).
  if (portal === "customer" && principal) {
    const unread = await unreadNotifications(principal);
    return unread > 0 ? { "/notifications": unread } : {};
  }
  // An admin's read-only view shows no counts (the shell reads no shop data under a view, P2-12 [17]).
  if (portal !== "shop" || !principal || !shopId || gate.viewAs) return {};
  const [awaiting, alerts] = await Promise.all([
    gate.role === "owner" ? awaitingOwner(principal, shopId) : 0,
    feedbackAlerts(principal, shopId),
  ]);
  return {
    ...(awaiting > 0 ? { "/dashboard/requests": awaiting } : {}),
    ...(alerts > 0 ? { "/dashboard/feedback": alerts } : {}),
  };
}

async function awaitingOwner(principal: Principal, shopId: string): Promise<number> {
  try {
    const scope = await requireShopRole(shopId, ["owner"], principal);
    return await countAwaitingOwner(scope, {
      requestedAfter: new Date(Date.now() - REQUEST_TTL_MS),
    });
  } catch (err) {
    log().warn(
      { err: serializeError(err), shopId },
      "portal shell: awaiting-owner count unavailable",
    );
    return 0;
  }
}

/** The caller's unread notifications; 0 when they can't be read. */
async function unreadNotifications(principal: Principal): Promise<number> {
  try {
    return (await countInboxUnread(await requireCustomer(principal))).all;
  } catch (err) {
    log().warn({ err: serializeError(err) }, "portal shell: unread notifications unavailable");
    return 0;
  }
}

/** The caller's unread low-rating alerts at a shop; 0 when they can't be read. */
export async function feedbackAlerts(principal: Principal, shopId: string): Promise<number> {
  try {
    return await countFeedbackAlerts(await requireCustomer(principal), shopId);
  } catch (err) {
    log().warn({ err: serializeError(err), shopId }, "portal shell: feedback alerts unavailable");
    return 0;
  }
}

export async function shellChrome(
  portal: Portal,
  gate: {
    principal: Principal | null;
    shopId?: string;
    role?: string;
    viewAs?: { shopName: string; expiresAt: Date };
  },
): Promise<ShellProps> {
  const { principal } = gate;
  const [shops, counts] = await Promise.all([
    portal === "shop" && principal ? memberShops(principal) : [],
    navCounts(portal, gate),
  ]);
  return {
    portal,
    signedIn: principal !== null,
    portals: principal ? portalLinks(principal) : [],
    shops,
    counts,
    // P2-02: the owner's count is the Awaiting owner tab, so the item opens that tab.
    targets: counts["/dashboard/requests"]
      ? { "/dashboard/requests": "/dashboard/requests?tab=awaiting" }
      : {},
    activeShopId: gate.shopId ?? null,
    role: portal === "customer" ? null : (gate.role ?? null),
    ...(gate.viewAs
      ? { viewAs: { shopName: gate.viewAs.shopName, endsAt: gate.viewAs.expiresAt.toISOString() } }
      : {}),
  };
}
