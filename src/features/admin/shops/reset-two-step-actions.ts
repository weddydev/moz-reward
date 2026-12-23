"use server";

import { z } from "zod";
import { STAFF_RESET_CHECKS, staffResetTarget } from "@/lib/staff-second-factor";
import {
  type PasskeyStepUpOptions,
  refineStepUpProof,
  stepUpProofFields,
  stepUpProofOf,
} from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import { type AdminRole, ALL_ADMIN_ROLES, type Principal } from "@/server/authz/policies";
import { AppError } from "@/server/errors";
import { resetStaffSecondFactor } from "@/server/services/staff-second-factor";

/**
 * "Reset two-step" for a shop owner or staff member (P5-14; docs/plans/fu-A-mfareset.md). Admin owner only. The step-up
 * for that person at that shop comes first (`stepUpForStaffTwoStepResetAction`), so a reset is counted once. The reset
 * lets every admin role as far as the service, which refuses all but the owner and audits the refusal.
 */

const uuid = z.uuid().transform((id) => id.toLowerCase());

const NO_AUTHENTICATOR =
  "Resetting someone's two-step needs an authenticator app on your own account. Add one in Security settings, then try again.";

const withSession =
  (roles: readonly AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(roles, p),
    sessionId: p?.sessionId,
  });

export const stepUpForStaffTwoStepResetAction = defineAction({
  name: "admin-shops.two-step-reset.step-up",
  input: z
    .object({ shopId: uuid, userId: uuid, ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: withSession(["owner"]),
  handler: async (
    input,
    { scope, sessionId },
    { ip },
  ): Promise<{ confirmed: true } | PasskeyStepUpOptions> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        staffResetTarget: staffResetTarget(input.shopId, input.userId),
        purpose: "staff-2fa-reset",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: NO_AUTHENTICATOR,
    });
  },
});

export const resetStaffTwoStepAction = defineAction({
  name: "admin-shops.two-step-reset",
  input: z
    .object({
      shopId: uuid,
      userId: uuid,
      numberLost: z.boolean(),
      checkedBy: z.enum(STAFF_RESET_CHECKS),
    })
    .strict(),
  authorize: withSession(ALL_ADMIN_ROLES),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    resetStaffSecondFactor(scope, { ...input, sessionId, ip }),
});
