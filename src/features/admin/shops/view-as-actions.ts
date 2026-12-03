"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { VIEW_AS_ROLES } from "@/server/portal/decide";
import { exitViewAs, startViewAs } from "@/server/services/view-as";

/**
 * View as shop (P2-12 step C, plan §3): start and exit are admin server actions (POST only [16]); the admin gate
 * (MFA session, IP allowlist C-24) allows owner and support. Every read of the view then goes through the shop page
 * gate, which re-checks the admin and audits each page; every shop action stays FORBIDDEN (memberships only).
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

const asViewer = async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(VIEW_AS_ROLES, p),
  principal: p,
});

export const startViewAsAction = defineAction({
  name: "admin-shops.view-as.start",
  input: z.object({ shopId: uuid }).strict(),
  authorize: asViewer,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: async (input, { scope, principal }): Promise<{ endsAt: string }> => {
    // requireAdminRole refused a null principal already; the check narrows the type.
    if (!principal) throw new Error("view-as: no principal after the admin gate");
    const view = await startViewAs(scope, principal, input.shopId);
    return { endsAt: view.expiresAt.toISOString() };
  },
});

export const exitViewAsAction = defineAction({
  name: "admin-shops.view-as.exit",
  input: z.object({}).strict(),
  authorize: asViewer,
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: async (_input, { scope }): Promise<{ shopId: string | null }> => {
    const ended = await exitViewAs(scope);
    return { shopId: ended?.shopId ?? null };
  },
});
