"use server";

import { z } from "zod";
import { ADMIN_REASON } from "@/lib/shop-admin";
import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import {
  closeShop,
  restoreShop,
  SHOP_ACTORS,
  SHOP_CLOSERS,
  suspendShop,
} from "@/server/services/admin-shops";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";

/**
 * Admin shop actions (P2-12, PRODUCT §16; plan docs/phases/P2-12-plan.md §1–2). The admin gate (requireAdminRole:
 * MFA session, IP allowlist C-24) names the roles each action allows; the services check the role again and the
 * database is the wall behind both (RLS, `shops_status_guard`). Limits fail closed: these change what a shop's
 * customers can do; each drops the offers feed's cache after commit, so the shop leaves (or comes back to) the
 * feed and Featured at once (C-138). Close needs a fresh TOTP step-up for that shop [19], asked for first with
 * `stepUpForShopCloseAction`.
 */

const uuid = z.uuid().transform((id) => id.toLowerCase());
// A loose ceiling only: the service gives the reason's length rule its own message.
const reason = z.string().max(ADMIN_REASON.max * 2);
const code = z.string().trim().min(6).max(12);

const CLOSE_NO_AUTHENTICATOR =
  "Closing a shop needs an authenticator app on your account. Add one in Security settings, then try again.";

const withSession =
  (roles: readonly AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(roles, p),
    sessionId: p?.sessionId,
  });

export const suspendShopAction = defineAction({
  name: "admin-shops.suspend",
  input: z.object({ shopId: uuid, reason }).strict(),
  authorize: (_input, p) => requireAdminRole(SHOP_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: async (input, scope, { ip, afterCommit }) => {
    const out = await suspendShop(scope, { ...input, ip });
    afterCommit(bumpOffersFeed); // a suspended shop leaves the feed and Featured at once (C-138, P3-13)
    return out;
  },
});

export const restoreShopAction = defineAction({
  name: "admin-shops.restore",
  input: z.object({ shopId: uuid, reason }).strict(),
  authorize: (_input, p) => requireAdminRole(SHOP_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: async (input, scope, { ip, afterCommit }) => {
    const out = await restoreShop(scope, { ...input, ip });
    afterCommit(bumpOffersFeed);
    return out;
  },
});

export const stepUpForShopCloseAction = defineAction({
  name: "admin-shops.close.step-up",
  input: z.object({ shopId: uuid, code }).strict(),
  authorize: withSession(SHOP_CLOSERS),
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    try {
      await stepUpWithTotp({
        target: { sessionId, userId: scope.userId, shopId: input.shopId, purpose: "shop-close" },
        code: input.code,
        ip,
      });
    } catch (err) {
      if (isAppError(err) && err.message === NO_AUTHENTICATOR_MESSAGE) {
        throw new AppError("FORBIDDEN", CLOSE_NO_AUTHENTICATOR);
      }
      throw err;
    }
    return { confirmed: true };
  },
});

export const closeShopAction = defineAction({
  name: "admin-shops.close",
  input: z.object({ shopId: uuid, reason, confirmCode: z.string().max(32) }).strict(),
  authorize: withSession(SHOP_CLOSERS),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (input, { scope, sessionId }, { ip, afterCommit }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    const out = await closeShop(scope, { ...input, sessionId, ip });
    afterCommit(bumpOffersFeed);
    return { status: out.status, redeemUntil: out.redeemUntil.toISOString() };
  },
});
