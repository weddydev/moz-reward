"use server";

import { z } from "zod";
import { ACTIVATION_INPUT, NOTE_MAX, REJECTION_REASON } from "@/lib/billing";
import { defineAction } from "@/server/actionTemplate";
import { stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { AppError } from "@/server/errors";
import {
  activateApplication,
  addApplicationNote,
  rejectApplication,
} from "@/server/services/applications";

/**
 * Applications (P2-09, PRODUCT §15–16; design docs/phases/P2-09-design.md "Roles" and "Limits"). The admin gate
 * (requireAdminRole: MFA session, IP allowlist C-24) names the roles each action allows; the services check the role
 * again and RLS (0053) is the wall behind both. Limits fail closed: these write money records and grant a shop.
 * Activation needs a fresh TOTP step-up for that application (Q1), asked for first with `stepUpForActivationAction`.
 */

const ACTIVATORS: AdminRole[] = ["owner", "finance"];
const uuid = z.uuid().transform((id) => id.toLowerCase());
const code = z.string().trim().min(6).max(12);

const withSession = (roles: AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(roles, p),
  sessionId: p?.sessionId,
});

export const stepUpForActivationAction = defineAction({
  name: "applications.step-up",
  input: z.object({ applicationId: uuid, code }).strict(),
  authorize: withSession(ACTIVATORS),
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    await stepUpWithTotp({
      target: {
        sessionId,
        userId: scope.userId,
        applicationId: input.applicationId,
        purpose: "shop-activate",
      },
      code: input.code,
      ip,
    });
    return { confirmed: true };
  },
});

export const activateApplicationAction = defineAction({
  name: "applications.activate",
  input: ACTIVATION_INPUT,
  authorize: withSession(ACTIVATORS),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, { scope, sessionId }, { ip }) =>
    activateApplication(scope, { ...input, sessionId, ip }),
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
