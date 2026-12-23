"use server";

import { z } from "zod";
import { STAFF_RESET_CHECKS } from "@/lib/staff-second-factor";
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
import { sendPasswordLink } from "@/server/services/password-link";

/**
 * "Send password link" (P5-14; docs/plans/fu-A-pwreset.md rule 1). Admin owner only. The step-up for that person comes
 * first (`stepUpForPasswordLinkAction`), so a link is counted once. Sending lets every admin role as far as the service,
 * which refuses all but the owner and audits the refusal. The answer never holds the link: it goes to the person's own
 * mailbox.
 */

const uuid = z.uuid().transform((id) => id.toLowerCase());

const NO_AUTHENTICATOR =
  "Sending a password link needs an authenticator app on your own account. Add one in Security settings, then try again.";

const withSession =
  (roles: readonly AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(roles, p),
    sessionId: p?.sessionId,
  });

export const stepUpForPasswordLinkAction = defineAction({
  name: "admin.password-link.step-up",
  input: z
    .object({ userId: uuid, ...stepUpProofFields })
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
        passwordLinkFor: input.userId,
        purpose: "admin-password-reset",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: NO_AUTHENTICATOR,
    });
  },
});

export const sendPasswordLinkAction = defineAction({
  name: "admin.password-link.send",
  input: z
    .object({ userId: uuid, shopId: uuid.nullable(), checkedBy: z.enum(STAFF_RESET_CHECKS) })
    .strict(),
  authorize: withSession(ALL_ADMIN_ROLES),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    sendPasswordLink(scope, { ...input, sessionId, ip }),
});
