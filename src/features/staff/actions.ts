"use server";

import { stepUpProofOf } from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireShopRole } from "@/server/authz";
import { AppError } from "@/server/errors";
import {
  changeStaffRole,
  deactivateStaffMember,
  inviteStaff,
  readStaffPage,
  resendInvite,
  revokeInvite,
  transferOwnership,
  updateStaffMember,
} from "@/server/services/staff";
import {
  inviteIdInput,
  inviteInput,
  memberIdInput,
  roleInput,
  shopOnlyInput,
  stepUpInput,
  updateMemberInput,
} from "./input";

/**
 * The Staff page's actions (P2-04, PRODUCT §2 + §14). Owner only: requireShopRole(['owner']) from the session, then
 * RLS (owner write) and the 0042 walls in the database. Granting or removing the owner role, deactivating an owner,
 * transferring ownership need a "staff-role" step-up first (the owner's authenticator code, SECURITY §2); letting staff
 * see phone numbers needs a "staff-reveal" one (P5-14).
 */

const OWNER = ["owner"] as const;
const owner = async ({ shopId }: { shopId: string }, p: Parameters<typeof requireShopRole>[2]) => ({
  scope: await requireShopRole(shopId, [...OWNER], p),
  sessionId: p?.sessionId,
});

export const staffPageAction = defineAction({
  name: "staff.page",
  input: shopOnlyInput,
  authorize: ({ shopId }, p) => requireShopRole(shopId, [...OWNER], p),
  rateLimit: { max: 120, windowSec: 60, failMode: "open" },
  handler: (_input, scope) => readStaffPage(scope),
});

export const stepUpForTeamAction = defineAction({
  name: "staff.step-up",
  input: stepUpInput,
  authorize: owner,
  handler: async (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return stepUp({
      target: { sessionId, userId: scope.userId, shopId: scope.shopId, purpose: input.purpose },
      proof: stepUpProofOf(input),
      ip,
    });
  },
});

export const inviteStaffAction = defineAction({
  name: "staff.invite",
  input: inviteInput,
  authorize: owner,
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    inviteStaff(scope, {
      email: input.email,
      role: input.role,
      perAwardLimit: input.perAwardLimit,
      canRevealPhone: input.canRevealPhone,
      sessionId,
      ip,
    }),
});

export const resendInviteAction = defineAction({
  name: "staff.invite-resend",
  input: inviteIdInput,
  authorize: owner,
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    resendInvite(scope, { inviteId: input.inviteId, sessionId, ip }),
});

export const revokeInviteAction = defineAction({
  name: "staff.invite-revoke",
  input: inviteIdInput,
  authorize: owner,
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: (input, { scope }, { ip }) => revokeInvite(scope, { inviteId: input.inviteId, ip }),
});

export const updateStaffMemberAction = defineAction({
  name: "staff.update",
  input: updateMemberInput,
  authorize: owner,
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    updateStaffMember(scope, {
      staffId: input.staffId,
      perAwardLimit: input.perAwardLimit,
      canRevealPhone: input.canRevealPhone,
      ...(input.canManageOffers === undefined ? {} : { canManageOffers: input.canManageOffers }),
      sessionId,
      ip,
    }),
});

export const changeStaffRoleAction = defineAction({
  name: "staff.role",
  input: roleInput,
  authorize: owner,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    changeStaffRole(scope, {
      staffId: input.staffId,
      role: input.role,
      perAwardLimit: input.perAwardLimit,
      sessionId,
      ip,
    }),
});

export const deactivateStaffAction = defineAction({
  name: "staff.deactivate",
  input: memberIdInput,
  authorize: owner,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    deactivateStaffMember(scope, { staffId: input.staffId, sessionId, ip }),
});

export const transferOwnershipAction = defineAction({
  name: "staff.transfer",
  input: memberIdInput,
  authorize: owner,
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    transferOwnership(scope, { staffId: input.staffId, sessionId, ip }),
});
