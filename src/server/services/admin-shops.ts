import "server-only";
import { parseShopId } from "@/lib/brand";
import { normaliseCode, SHOP_CODE_LENGTH } from "@/lib/codes";
import { newId } from "@/lib/id";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { PasswordLink } from "@/lib/password-reset";
import { planStatusOn } from "@/lib/plan-state";
import { adminShopActionProblem, closureRedeemUntil, reasonProblem } from "@/lib/shop-admin";
import type { SocialNetwork } from "@/lib/social-links";
import { londonDate, shopDate } from "@/lib/time";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { notify } from "@/server/notifications/notify";
import type { NotificationPayload } from "@/server/notifications/types";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type AdminShopCursor,
  type AdminShopFilters,
  type AdminShopKpis,
  type AdminShopListItem,
  type AdminShopPayment,
  type AdminShopPlan,
  type AdminShopProfile,
  type AdminShopStaffMember,
  activeOwnerIds,
  deleteSocialLink,
  endSuspension,
  listAdminShops,
  listShopCategories,
  listShopPayments,
  listShopStaffForAdmin,
  listSuspensions,
  openSuspension,
  readAdminShopProfile,
  readShopForAction,
  readShopKpis,
  readShopPlan,
  setShopStatusFrom,
  readRestorePlan,
} from "@/server/repos/admin-shops";
import { type InvoiceListItem, listInvoices } from "@/server/repos/invoices";
import { listAdminPasswordLinks } from "@/server/repos/password-reset";
import { listStaffResetFacts, type StaffResetFacts } from "@/server/repos/staff-second-factor";
import { audit } from "@/server/services/audit";
import { invalidateShopLanding } from "@/server/services/shop-landing";

/*
 * Admin shop actions (P2-12, PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2). Each is one transaction: the
 * shop row locked, the rule checked (`src/lib/shop-admin.ts`), a compare-and-set on the status (the database's
 * `shops_status_guard` enforces the same transitions), the owners' notice (in-app + email through the outbox) and
 * the audit row. Nothing is sent unless it all commits. After the commit the shop's cached landing page is dropped
 * (P1-02), so its new status shows at once.
 */

/** Suspend, restore and remove a social link (PRODUCT §16 "Shops"). */
export const SHOP_ACTORS: readonly AdminRole[] = ["owner", "support"];
/** Close is terminal: the admin owner only, with the shop's code typed and a fresh TOTP step-up [19]. */
export const SHOP_CLOSERS: readonly AdminRole[] = ["owner"];

/** Read the shops list and a shop's page (PRODUCT §16; plan §1): owner and support. */
export const SHOP_READERS: readonly AdminRole[] = ["owner", "support"];
/** Plan, payments and invoices on those pages, and the plan filter: the admin owner (support can't read them, RLS). */
export const SHOP_BILLING_READERS: readonly AdminRole[] = ["owner"];

export const ADMIN_SHOPS_PAGE_SIZE = 50;
const DAY_MS = 86_400_000;
/** The detail page's KPI window. */
export const SHOP_KPI_DAYS = 30;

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

async function lockedShop(scope: AdminScope, tx: Transaction, raw: string) {
  const shopId = parseShopId(raw);
  if (!shopId) throw new AppError("NOT_FOUND");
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
      effectiveOn: shopDate(now, shop.country),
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
 * P5-14: takes one social link off a shop's public page (the Website link accepts any https host). The owner can add
 * a link again in Settings. `link` is the one the admin saw: one the owner has changed since stays (CONFLICT). The audit row names the network and the reason, never the link.
 */
// admin-scope: an audited action on the one shop named
export async function removeShopSocialLink(
  scope: AdminScope,
  input: AdminShopInput & { network: SocialNetwork; link: string },
): Promise<{ removed: SocialNetwork }> {
  requireRole(scope, SHOP_ACTORS);
  const reason = cleanReason(input.reason);
  const { network, link } = input;
  const shopCode = await transaction(scope, async (tx) => {
    const shop = await lockedShop(scope, tx, input.shopId);
    if (!(await deleteSocialLink(scope, tx, { shopId: shop.id, network, link }))) {
      throw new AppError("CONFLICT", ADMIN_SHOP_MESSAGES.conflict);
    }
    await audit(tx, {
      actor: scope,
      action: "shop.social_link_removed",
      entity: "shop",
      entityId: shop.id,
      meta: { network, reason },
      ip: input.ip,
    });
    return shop.shopCode;
  });
  await invalidateShopLanding(shopCode);
  return { removed: network };
}

/**
 * Restores a suspended shop: ends its suspension and moves every reward that was still valid when it was
 * suspended on by the time suspended (C-109, `restore_shop_rewards`), in the same transaction as the status.
 * A shop suspended before 0059 has no suspension row: it is restored with nothing to move.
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
    // C-144: the state the plan's dates give today (a plan that ran out meanwhile lands in grace or restricted).
    // Read while the shop is still suspended (the definer answers for a suspended shop only). No plan: active.
    const plan = await readRestorePlan(scope, tx, shop.id);
    const to: ShopStatus = plan ? planStatusOn(plan, londonDate(now)) : "active";
    const moved = await setShopStatusFrom(scope, tx, { shopId: shop.id, from: "suspended", to });
    if (!moved) throw new AppError("CONFLICT", ADMIN_SHOP_MESSAGES.conflict);
    await notifyOwners(scope, tx, {
      shopId: shop.id,
      status: "restored",
      effectiveOn: shopDate(now, shop.country),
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
      effectiveOn: shopDate(closed.closedAt, shop.country),
      redeemUntil: shopDate(redeemUntil, shop.country),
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

// ── Reads (step D; plan §4). Each page view writes one `admin.read` row (M6). ─────────────────────────────────────

export type AdminShopsPage = {
  items: AdminShopListItem[];
  categories: string[];
  next: AdminShopCursor | null;
};

/**
 * One page of the shops list: keyset pages of 50 by name. The plan filter is the admin owner's only (support can't
 * read plans): for anyone else it is dropped, never an error.
 */
export async function listAdminShopsPage(
  scope: AdminScope,
  q: { filters: AdminShopFilters; after: AdminShopCursor | null },
): Promise<AdminShopsPage> {
  requireRole(scope, SHOP_READERS);
  const filters = SHOP_BILLING_READERS.includes(scope.role)
    ? q.filters
    : { ...q.filters, plan: null };
  return adminRead(scope, { entity: "shop", reason: "shops.list" }, async (tx) => {
    const rows = await listAdminShops(scope, tx, {
      filters,
      after: q.after,
      limit: ADMIN_SHOPS_PAGE_SIZE + 1,
    });
    const categories = await listShopCategories(scope, tx);
    const items = rows.slice(0, ADMIN_SHOPS_PAGE_SIZE);
    const last = items.at(-1);
    return {
      items,
      categories,
      next: rows.length > ADMIN_SHOPS_PAGE_SIZE && last ? { name: last.name, id: last.id } : null,
    };
  });
}

export type AdminShopDetail = {
  profile: AdminShopProfile;
  staff: AdminShopStaffMember[];
  /** P5-14: who the admin owner may reset two-step for, and the last link; null for support, who can't reset. */
  resets: StaffResetFacts[] | null;
  /** P5-14: how the last password link an admin sent each active member stands; null for support, who can't send one. */
  passwordLinks: Map<string, PasswordLink> | null;
  kpis: AdminShopKpis;
  suspensions: Awaited<ReturnType<typeof listSuspensions>>;
  /** The admin owner's only; null for support (and for a shop with no plan yet). */
  billing: {
    plan: AdminShopPlan | null;
    payments: AdminShopPayment[];
    invoices: InvoiceListItem[];
  } | null;
};

/** One shop's admin page; an unknown id is NOT_FOUND. */
export async function readAdminShopDetail(
  scope: AdminScope,
  raw: string,
  now: Date = new Date(),
): Promise<AdminShopDetail> {
  requireRole(scope, SHOP_READERS);
  const shopId = parseShopId(raw);
  if (!shopId) throw new AppError("NOT_FOUND");
  const billingReader = SHOP_BILLING_READERS.includes(scope.role);
  const page = await adminRead(
    scope,
    { entity: "shop", entityId: shopId, reason: "shops.detail" },
    async (tx) => {
      const profile = await readAdminShopProfile(scope, tx, shopId);
      if (!profile) return null;
      const staff = await listShopStaffForAdmin(scope, tx, shopId);
      const resets = scope.role === "owner" ? await listStaffResetFacts(scope, tx, shopId) : null;
      const passwordLinks = resets
        ? await listAdminPasswordLinks(
            scope,
            tx,
            resets.map((r) => r.userId),
          )
        : null;
      const since = new Date(now.getTime() - SHOP_KPI_DAYS * DAY_MS);
      const kpis = await readShopKpis(scope, tx, { shopId, since });
      const suspensions = await listSuspensions(scope, tx, shopId);
      const billing = billingReader
        ? {
            plan: await readShopPlan(scope, tx, shopId),
            payments: await listShopPayments(scope, tx, shopId),
            invoices: await listInvoices(scope, tx, { shopId, limit: 24, offset: 0 }),
          }
        : null;
      return { profile, staff, resets, passwordLinks, kpis, suspensions, billing };
    },
  );
  if (!page) throw new AppError("NOT_FOUND");
  return page;
}
