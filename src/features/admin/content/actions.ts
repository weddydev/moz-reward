"use server";

import { awardCapInput } from "@/lib/award-cap";
import {
  type PasskeyStepUpOptions,
  refineStepUpProof,
  stepUpProofFields,
  stepUpProofOf,
} from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError } from "@/server/errors";
import { awardCapStepUp, setAwardCap } from "@/server/services/award-cap";

/**
 * The platform cap per award on Content settings (C-97; P2-15 plan §1, §5, §7; design check LOW 1). Admin owner only:
 * the admin gate (requireAdminRole: MFA session, IP allowlist C-24), the service's check, RLS (0029) and the trigger
 * (0089). The card asks for the step-up first (`stepUpForAwardCapAction`, bound to the exact new values), then saves.
 * The service holds the 10-an-hour limit (plan §7); the limit here only stops a flood. All fail closed.
 */

const ownerWithSession = async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(["owner"], p),
  sessionId: p?.sessionId,
});

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";

export const stepUpForAwardCapAction = defineAction({
  name: "content.award-cap.step-up",
  input: awardCapInput.extend(stepUpProofFields).strict().superRefine(refineStepUpProof),
  authorize: ownerWithSession,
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
        ...awardCapStepUp({ pence: input.pence, gold: input.gold }),
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: STEP_UP_NO_AUTHENTICATOR,
    });
  },
});

export const setAwardCapAction = defineAction({
  name: "content.award-cap.set",
  input: awardCapInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) => setAwardCap(scope, { ...input, sessionId, ip }),
});
