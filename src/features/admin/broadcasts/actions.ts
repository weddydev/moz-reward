"use server";

import { z } from "zod";
import { BROADCAST_TEXT, broadcastDraft, broadcastWhen } from "@/lib/broadcast-text";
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
import { broadcastStepUp, cancelBroadcast, createBroadcast } from "@/server/services/broadcasts";

/**
 * Platform broadcasts (P4-09; PRODUCT §16; plan §2 decisions 7 and 10, §4). Admin owner only: the admin gate
 * (requireAdminRole: MFA session, IP allowlist C-24), the service's check, RLS and the guard (migration 0132). The
 * composer asks for the step-up first (`stepUpForBroadcastAction`, bound to the exact normalised content), then
 * sends. The service holds the 10-a-day limit and the 5-waiting cap; the limits here only stop a flood. All fail closed.
 *
 * The draft is checked here for shape and raw size only; the service normalises it and applies every text rule
 * (`broadcastDraft`), so the step-up and the send hash the same content.
 */

const ownerWithSession = async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(["owner"], p),
  sessionId: p?.sessionId,
});

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";
const LIMIT = { max: 20, windowSec: 60, failMode: "closed" } as const;

const draftShape = z
  .object({
    title: z.string().max(BROADCAST_TEXT.title * 4),
    body: z.string().max(BROADCAST_TEXT.body * 4),
    when: broadcastWhen,
    showDays: broadcastDraft.shape.showDays,
  })
  .strict();

export const stepUpForBroadcastAction = defineAction({
  name: "broadcasts.step-up",
  input: draftShape.extend(stepUpProofFields).strict().superRefine(refineStepUpProof),
  authorize: ownerWithSession,
  rateLimit: LIMIT,
  handler: async (
    { code, passkey, ...draft },
    { scope, sessionId },
    { ip },
  ): Promise<{ confirmed: true } | PasskeyStepUpOptions> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    // A draft its rules refuse gets no grant (VALIDATION with the field's message).
    const target = broadcastStepUp(draft);
    return stepUp({
      target: { sessionId, userId: scope.userId, ...target },
      proof: stepUpProofOf({ code, passkey }),
      ip,
      noAuthenticator: STEP_UP_NO_AUTHENTICATOR,
    });
  },
});

export const createBroadcastAction = defineAction({
  name: "broadcasts.create",
  input: draftShape,
  authorize: ownerWithSession,
  rateLimit: LIMIT,
  handler: async (draft, { scope, sessionId }, { ip }) => {
    const { broadcastId, sendAt, showUntil } = await createBroadcast(scope, {
      ...draft,
      sessionId,
      ip,
    });
    return { broadcastId, sendAt: sendAt.toISOString(), showUntil: showUntil.toISOString() };
  },
});

export const cancelBroadcastAction = defineAction({
  name: "broadcasts.cancel",
  input: z.object({ broadcastId: z.uuid().transform((id) => id.toLowerCase()) }).strict(),
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: LIMIT,
  handler: ({ broadcastId }, scope, { ip }) => cancelBroadcast(scope, { broadcastId, ip }),
});
