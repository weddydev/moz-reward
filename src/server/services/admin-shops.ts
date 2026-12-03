import "server-only";
import { normaliseCode, SHOP_CODE_LENGTH } from "@/lib/codes";
import { newId } from "@/lib/id";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import { adminShopActionProblem, closureRedeemUntil, reasonProblem } from "@/lib/shop-admin";
import { londonDate } from "@/lib/time";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { notify } from "@/server/notifications/notify";
import type { NotificationPayload } from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import {
  activeOwnerIds,
  endSuspension,
  openSuspension,
  readShopForAction,
  setShopStatusFrom,
} from "@/server/repos/admin-shops";
import { audit } from "@/server/services/audit";
import { invalidateShopLanding } from "@/server/services/shop-landing";

/*
 * Admin shop actions (P2-12, PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2). Each is one transaction: the
 * shop row locked, the rule checked (`src/lib/shop-admin.ts`), a compare-and-set on the status (the database's
 * `shops_status_guard` enforces the same transitions), the owners' notice (in-app + email through the outbox) and
 * the audit row. Nothing is sent unless it all commits. After the commit the shop's cached landing page is dropped
 * (P1-02), so its new status shows at once.
 */

/** Suspend and restore (PRODUCT §16 "Shops"). */
export const SHOP_ACTORS: readonly AdminRole[] = ["owner", "support"];
/** Close is terminal: the admin owner only, with the shop's code typed and a fresh TOTP step-up [19]. */
export const SHOP_CLOSERS: readonly AdminRole[] = ["owner"];

/**
 * Where a restore lands. Until P2-10's `planStatusOn` is on main (C-144, step F), `active`; a test pins it so the
 * swap is a visible change.
 */
export const RESTORE_STATUS: ShopStatus = "active";

export const ADMIN_SHOP_MESSAGES = {
  conflict: "Someone changed this shop just now. Reload to see where it stands.",
  confirmCode: "Type the shop's code exactly as shown to confirm.",
  stepUp: "Please confirm it's you with your authenticator app first.",
} as const;

function requireRole(scope: AdminScope, roles: readonly AdminRole[]): void {
  if (!roles.includes(scope.role)) throw new AppError("FORBIDDEN");
}

const field = (name: string, message: string): AppError =>
  new AppError("VALIDATION", message, { [name]: [message] });

/** The trimmed reason, or a field error (10–500 characters). */
function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  const problem = reasonProblem(trimmed);
  if (problem) throw field("reason", problem);
  return trimmed;
}

async function lockedShop(scope: AdminScope, tx: Transaction, shopId: string) {
  // admin-scope: the one shop this action changes, locked for the action's transaction
  const shop = await readShopForAction(scope, tx, shopId, true);
  if (!shop) throw new AppError("NOT_FOUND");
  return shop;
}

/** The shop's active owners get the status notice (in-app; the email goes through the outbox). */
async function notifyOwners(
  scope: AdminScope,
  tx: Transaction,
  payload: NotificationPayload<"shop_status_changed">,
): Promise<void> {
  // admin-scope: the owners of the shop this action changed
  const owners = await activeOwnerIds(scope, tx, payload.shopId);
  await notify(scope, tx, owners, { type: "shop_status_changed", shopId: payload.shopId, payload });
}

export type AdminShopInput = { shopId: string; reason: string; ip: string };

/** Suspends a shop in a dated state: opens its suspension (C-109 pause starts) and tells its owners. */
// admin-scope: an audited action on the one shop named
export async function suspendShop(
  scope: AdminScope,
  input: AdminShopInput,
  now: Date = new Date(),
): Promise<{ status: "suspended" }> {
  requireRole(scope, SHOP_ACTORS);
  const reason = cleanReason(input.reason);
  const shopCode = await transaction(scope, async (tx) => {
    const shop = await lockedShop(scope, tx, input.shopId);
    const problem = adminShopActionProblem("suspend", shop.status);
    if (problem) throw new AppError("CONFLICT", problem);
    await openSuspension(scope, tx, { id: newId(), shopId: shop.id, reason });
    const moved = await setShopStatusFrom(scope, tx, {
      shopId: shop.id,
      from: shop.status,
      to: "suspended",
    });
    if (!moved) throw new AppError("CONFLICT", ADMIN_SHOP_MESSAGES.conflict);
    await notifyOwners(scope, tx, {
      shopId: shop.id,
      status: "suspended",
      effectiveOn: londonDate(now),
      redeemUntil: null,
    });
    await audit(tx, {
      actor: scope,
      action: "shop.suspend",
      entity: "shop",
      entityId: shop.id,
      meta: { from: shop.status, to: "suspended", reason },
      ip: input.ip,
    });
    return shop.shopCode;
  });
  await invalidateShopLanding(shopCode);
  return { status: "suspended" };
}

/**
 * Restores a suspended shop: ends its suspension and moves every reward that was still valid when it was
 * suspended on by the time suspended (C-109, `restore_shop_rewards`), in the same transaction as the status.
 * A shop suspended before 0057 has no suspension row: it is restored with nothing to move.
 */
// admin-scope: an audited action on the one shop named
export async function restoreShop(
  scope: AdminScope,
  input: AdminShopInput,
  now: Date = new Date(),
): Promise<{ status: ShopStatus; rewardsMoved: number }> {
  requireRole(scope, SHOP_ACTORS);
  const reason = cleanReason(input.reason);
  const { shopCode, ...out } = await transaction(scope, async (tx) => {
    const shop = await lockedShop(scope, tx, input.shopId);
    const problem = adminShopActionProblem("restore", shop.status);
    if (problem) throw new AppError("CONFLICT", problem);
    const rewardsMoved = (await endSuspension(scope, tx, { shopId: shop.id, reason })) ?? 0;
    const to = RESTORE_STATUS;
    const moved = await setShopStatusFrom(scope, tx, { shopId: shop.id, from: "suspended", to });
    if (!moved) throw new AppError("CONFLICT", ADMIN_SHOP_MESSAGES.conflict);
    await notifyOwners(scope, tx, {
      shopId: shop.id,
      status: "restored",
      effectiveOn: londonDate(now),
      redeemUntil: null,
    });
    await audit(tx, {
      actor: scope,
      action: "shop.restore",
      entity: "shop",
      entityId: shop.id,
      meta: { from: "suspended", to, reason, rewardsMoved },
      ip: input.ip,
    });
    return { status: to, rewardsMoved, shopCode: shop.shopCode };
  });
  await invalidateShopLanding(shopCode);
  return out;
}

/**
 * Closes a shop (terminal). A suspended shop's suspension ends first with the same reward shift [13], so the 30
 * redeem days start from a fair expiry. The owners get the notice, every current member the closure notice (a
 * job in pages, after commit), and the admin's TOTP step-up for this shop is used up last: without it nothing is
 * kept.
 */
// admin-scope: an audited action on the one shop named
export async function closeShop(
  scope: AdminScope,
  input: AdminShopInput & { confirmCode: string; sessionId: string },
): Promise<{ status: "closed"; redeemUntil: Date; rewardsMoved: number }> {
  requireRole(scope, SHOP_CLOSERS);
  const reason = cleanReason(input.reason);
  const { shopCode, ...out } = await transaction(scope, async (tx) => {
    const shop = await lockedShop(scope, tx, input.shopId);
    const problem = adminShopActionProblem("close", shop.status);
    if (problem) throw new AppError("CONFLICT", problem);
    if (normaliseCode(input.confirmCode, SHOP_CODE_LENGTH) !== shop.shopCode) {
      throw field("confirmCode", ADMIN_SHOP_MESSAGES.confirmCode);
    }
    const rewardsMoved =
      shop.status === "suspended"
        ? ((await endSuspension(scope, tx, { shopId: shop.id, reason })) ?? 0)
        : 0;
    const closed = await setShopStatusFrom(scope, tx, {
      shopId: shop.id,
      from: shop.status,
      to: "closed",
    });
    if (!closed?.closedAt) throw new AppError("CONFLICT", ADMIN_SHOP_MESSAGES.conflict);
    const redeemUntil = closureRedeemUntil(closed.closedAt);
    await notifyOwners(scope, tx, {
      shopId: shop.id,
      status: "closed",
      effectiveOn: londonDate(closed.closedAt),
      redeemUntil: londonDate(redeemUntil),
    });
    await writeOutbox(scope, tx, "notifications", "shop-closing", { shopId: shop.id });
    await audit(tx, {
      actor: scope,
      action: "shop.close",
      entity: "shop",
      entityId: shop.id,
      meta: { from: shop.status, to: "closed", reason, rewardsMoved },
      ip: input.ip,
    });
    const granted = await consumeStepUp({
      sessionId: input.sessionId,
      userId: scope.userId,
      shopId: shop.id,
      purpose: "shop-close",
    });
    if (!granted) throw new AppError("MFA_REQUIRED", ADMIN_SHOP_MESSAGES.stepUp);
    return { status: "closed" as const, redeemUntil, rewardsMoved, shopCode: shop.shopCode };
  });
  await invalidateShopLanding(shopCode);
  return out;
}
