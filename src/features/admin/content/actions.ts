"use server";

import { z } from "zod";
import { awardCapInput } from "@/lib/award-cap";
import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import { awardCapStepUp, setAwardCap } from "@/server/services/award-cap";

/**
 * The platform cap per award on Content settings (C-97; P2-15 plan §1, §5, §7; design check LOW 1). Admin owner only:
 * the admin gate (requireAdminRole: MFA session, IP allowlist C-24), the service's check, RLS (0029) and the trigger
 * (0088). The card asks for the step-up first (`stepUpForAwardCapAction`, bound to the exact new values), then saves.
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
  input: awardCapInput.extend({ code: z.string().trim().min(6).max(12) }).strict(),
  authorize: ownerWithSession,
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    try {
      await stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          ...awardCapStepUp({ pence: input.pence, gold: input.gold }),
        },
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

export const setAwardCapAction = defineAction({
  name: "content.award-cap.set",
  input: awardCapInput,
  authorize: ownerWithSession,
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) => setAwardCap(scope, { ...input, sessionId, ip }),
});
