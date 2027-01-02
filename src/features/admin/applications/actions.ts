"use server";

import { z } from "zod";
import { ACTIVATION_INPUT, NOTE_MAX, REJECTION_REASON } from "@/lib/billing";
import {
  type PasskeyStepUpOptions,
  refineStepUpProof,
  stepUpProofFields,
  stepUpProofOf,
} from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { shopCountriesForRequest } from "@/server/demo-mode";
import { AppError } from "@/server/errors";
import { activateApplication } from "@/server/services/application-activation";
import {
  addApplicationNote,
  rejectApplication,
  resendOwnerInvite,
} from "@/server/services/applications";

/**
 * Applications (P2-09, PRODUCT §15–16; design docs/phases/P2-09-design.md "Roles" and "Limits"). The admin gate
 * (requireAdminRole: MFA session, IP allowlist C-24) names the roles each action allows; the services check the role
 * again and RLS (0053) is the wall behind both. Limits fail closed: these write money records and grant a shop.
 * Activation needs a fresh TOTP step-up for that application (Q1), asked for first with `stepUpForActivationAction`;
 * re-sending the owner invite needs its own (P5-14), with `stepUpForOwnerInviteAction`.
 */

const ACTIVATORS: AdminRole[] = ["owner", "finance"];
const INVITE_RESENDERS: AdminRole[] = ["owner", "support"];

/** A passkey-only admin (no authenticator app) can't confirm an activation (Q1): say what to do instead. */
const ACTIVATION_NO_AUTHENTICATOR =
  "Activating a shop needs an authenticator app on your account. Add one in Security settings, then try again.";
const OWNER_INVITE_NO_AUTHENTICATOR =
  "Re-sending an owner invite needs an authenticator app on your account. Add one in Security settings, then try again.";
const uuid = z.uuid().transform((id) => id.toLowerCase());

const withSession = (roles: AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(roles, p),
  sessionId: p?.sessionId,
});

export const stepUpForActivationAction = defineAction({
  name: "applications.step-up",
  input: z
    .object({ applicationId: uuid, ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: withSession(ACTIVATORS),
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
        applicationId: input.applicationId,
        purpose: "shop-activate",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: ACTIVATION_NO_AUTHENTICATOR,
    });
  },
});

export const activateApplicationAction = defineAction({
  name: "applications.activate",
  input: ACTIVATION_INPUT,
  authorize: withSession(ACTIVATORS),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (input, { scope, sessionId }, { ip }) =>
    activateApplication(
      scope,
      { ...input, sessionId, ip },
      new Date(),
      await shopCountriesForRequest(),
    ),
});

export const rejectApplicationAction = defineAction({
  name: "applications.reject",
  input: z
    .object({
      applicationId: uuid,
      // A loose ceiling only: the service gives the reason's length rule its own message.
      reason: z.string().max(REJECTION_REASON.max * 2),
    })
    .strict(),
  authorize: (_input, p) => requireAdminRole(["owner", "support"], p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => rejectApplication(scope, { ...input, ip }),
});

export const addApplicationNoteAction = defineAction({
  name: "applications.note",
  input: z.object({ applicationId: uuid, body: z.string().max(NOTE_MAX * 2) }).strict(),
  authorize: (_input, p) => requireAdminRole(["owner", "support", "finance"], p),
  rateLimit: { max: 30, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => addApplicationNote(scope, { ...input, ip }),
});

/** P5-14: the step-up a re-sent owner invite needs, for that one application. */
export const stepUpForOwnerInviteAction = defineAction({
  name: "applications.owner-invite-step-up",
  input: z
    .object({ applicationId: uuid, ...stepUpProofFields })
    .strict()
    .superRefine(refineStepUpProof),
  authorize: withSession(INVITE_RESENDERS),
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
        applicationId: input.applicationId,
        purpose: "owner-invite",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: OWNER_INVITE_NO_AUTHENTICATOR,
    });
  },
});

/** M5: re-send an activated shop's owner invite while it has no active owner (admin owner/support; step-up first). */
export const resendOwnerInviteAction = defineAction({
  name: "applications.owner-invite-resend",
  input: z.object({ applicationId: uuid }).strict(),
  authorize: withSession(INVITE_RESENDERS),
  rateLimit: { max: 20, windowSec: 60 * 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    resendOwnerInvite(scope, { ...input, sessionId, ip }),
});
