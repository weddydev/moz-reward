"use server";

import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import {
  changeAdminRole,
  inviteAdmin,
  removeAdmin,
  resetAdminSecondFactor,
  resendAdminInvite,
  revokeAdminInvite,
  teamStepUpTarget,
} from "@/server/services/admin-team";
import {
  adminInviteIdInput,
  adminInviteInput,
  adminRoleInput,
  adminTeamStepUpInput,
  adminUserInput,
} from "./input";

/**
 * Admin Team actions (P2-15, PRODUCT §2 + §16; plan docs/phases/P2-15-plan.md §1–2, §7). Admin owner only: the admin
 * gate (requireAdminRole: MFA session, IP allowlist C-24), the service's check, then RLS and the 0086 walls. Every
 * change but revoking an invite needs a fresh TOTP step-up for its own purpose, bound to the exact change, asked for
 * first with `stepUpForAdminTeamAction`. The services hold the per-owner hourly limits (plan §7); the limits here only
 * stop a flood. All fail closed.
 */

const OWNERS: readonly AdminRole[] = ["owner"];

const owner = (_input: unknown, p: Principal | null) => requireAdminRole(OWNERS, p);
const ownerWithSession = async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(OWNERS, p),
  sessionId: p?.sessionId,
});

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";

export const stepUpForAdminTeamAction = defineAction({
  name: "admin-team.step-up",
  input: adminTeamStepUpInput,
  authorize: ownerWithSession,
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    try {
      await stepUpWithTotp({
        target: { sessionId, userId: scope.userId, ...teamStepUpTarget(input.for) },
        code: input.code,
        ip,
      });
    } catch (err) {
      if (isAppError(err) && err.message === NO_AUTHENTICATOR_MESSAGE) {
        throw new AppError("FORBIDDEN", STEP_UP_NO_AUTHENTICATOR);
      }
      throw err;
    }
    return { confirmed: true };
  },
});

export const inviteAdminAction = defineAction({
  name: "admin-team.invite",
  input: adminInviteInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) => inviteAdmin(scope, { ...input, sessionId, ip }),
});

export const resendAdminInviteAction = defineAction({
  name: "admin-team.invite.resend",
  input: adminInviteIdInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    resendAdminInvite(scope, { ...input, sessionId, ip }),
});

export const revokeAdminInviteAction = defineAction({
  name: "admin-team.invite.revoke",
  input: adminInviteIdInput,
  authorize: owner,
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => revokeAdminInvite(scope, { ...input, ip }),
});

export const changeAdminRoleAction = defineAction({
  name: "admin-team.role",
  input: adminRoleInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    changeAdminRole(scope, { ...input, sessionId, ip }),
});

export const removeAdminAction = defineAction({
  name: "admin-team.remove",
  input: adminUserInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) => removeAdmin(scope, { ...input, sessionId, ip }),
});

export const resetAdminSecondFactorAction = defineAction({
  name: "admin-team.2fa-reset",
  input: adminUserInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    resetAdminSecondFactor(scope, { ...input, sessionId, ip }),
});
