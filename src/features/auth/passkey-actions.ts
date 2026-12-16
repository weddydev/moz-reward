"use server";

import { z } from "zod";
import {
  type PasskeyStepUpOptions,
  refineStepUpProof,
  stepUpProofFields,
  stepUpProofOf,
} from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { removeOwnPasskey } from "@/server/auth/passkeys";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireOwnSecurity } from "@/server/authz";

/**
 * The security page's passkey actions (P5-07 plan row 6; design check HIGH-3). Staff and admin accounts with an MFA
 * session, own passkeys only (the user id is the session's). Each change needs its own step-up: a current
 * authenticator code, or an existing passkey (two calls: `passkey: "options"`, then the assertion).
 */

/**
 * Before "Add a passkey": a `passkey-add` grant for this session, which the registration ceremony uses up when it
 * starts (auth.ts). `{ confirmed: true }` → the page starts the ceremony.
 */
export const stepUpForPasskeyAddAction = defineAction({
  name: "passkeys.add.step-up",
  input: z
    .object({ ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: async (_input: unknown, p) => requireOwnSecurity(p),
  handler: async (input, { scope, sessionId }, { ip }) =>
    stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        passkeyTarget: `add:${scope.userId}`,
        purpose: "passkey-add",
      },
      proof: stepUpProofOf(input),
      ip,
    }),
});

/**
 * "Remove" on one passkey: the step-up for that passkey, then the removal (an admin owner's last passkey is refused,
 * with a pointer to the admin 2FA reset).
 */
export const removePasskeyAction = defineAction({
  name: "passkeys.remove",
  input: z
    .object({ passkeyId: z.uuid(), ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: async (_input: unknown, p) => requireOwnSecurity(p),
  handler: async (
    input,
    { scope, sessionId },
    { ip },
  ): Promise<PasskeyStepUpOptions | { removed: true; remaining: number }> => {
    const proved = await stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        passkeyTarget: `remove:${input.passkeyId}`,
        purpose: "passkey-remove",
      },
      proof: stepUpProofOf(input),
      ip,
    });
    if ("passkeyOptions" in proved) return proved;
    return removeOwnPasskey({ userId: scope.userId, sessionId, passkeyId: input.passkeyId, ip });
  },
});
