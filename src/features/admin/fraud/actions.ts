"use server";

import { z } from "zod";
import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { AdminRole, Principal } from "@/server/authz/policies";
import { REVERSAL_REASONS } from "@/server/db/schema";
import { AppError, isAppError } from "@/server/errors";
import {
  confirmFraudFlag,
  contactFraudFlagShop,
  dismissFraudFlag,
  FRAUD_ACTORS,
  FRAUD_READERS,
  retryFraudFlagAction as retryFlagAction,
  reverseFraudFlagAward,
  suspendFraudFlagCustomer,
  suspendFraudFlagStaff,
  voidFraudFlagGameSession,
} from "@/server/services/fraud-monitor";

/**
 * The fraud monitor's actions (P4-08 plan §4; design check M7). Each takes the flag id and a note, reason or message
 * only (`.strict()`: an extra key such as `receiptId`, `userId`, `shopId` or `sessionId` is a VALIDATION error before
 * anything is read); the service reads every target from the flag row. The admin gate (`requireAdminRole`: MFA
 * session, IP allowlist) names the roles; the service checks again and counts the shared flag-write limit (60 an hour
 * per admin, fails closed); the database is the wall behind both. A reversal and a staff suspension need a fresh TOTP
 * step-up for that flag, asked for first with `stepUpForFraudFlagAction`.
 */

const flagId = z.uuid();
// Loose ceilings only: the service gives each length rule its own message.
const note = z.string().max(2_000);
const code = z.string().trim().min(6).max(12);

const STEP_UP_NO_AUTHENTICATOR =
  "This action needs an authenticator app on your account. Add one in Security settings, then try again.";

const withSession =
  (roles: readonly AdminRole[]) => async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(roles, p),
    sessionId: p?.sessionId,
  });

export const dismissFraudFlagAction = defineAction({
  name: "admin-fraud.dismiss",
  input: z.object({ flagId, note }).strict(),
  authorize: (_input, p) => requireAdminRole(FRAUD_READERS, p),
  handler: (input, scope, { ip }) => dismissFraudFlag(scope, { ...input, ip }),
});

export const confirmFraudFlagAction = defineAction({
  name: "admin-fraud.confirm",
  input: z.object({ flagId, note: note.optional() }).strict(),
  authorize: (_input, p) => requireAdminRole(FRAUD_READERS, p),
  handler: (input, scope, { ip }) => confirmFraudFlag(scope, { ...input, ip }),
});

export const stepUpForFraudFlagAction = defineAction({
  name: "admin-fraud.step-up",
  input: z
    .object({ flagId, purpose: z.enum(["fraud-reverse", "fraud-staff-suspend"]), code })
    .strict(),
  authorize: withSession(FRAUD_ACTORS),
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    try {
      await stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          flagId: input.flagId.toLowerCase(),
          purpose: input.purpose,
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

export const reverseFraudFlagAction = defineAction({
  name: "admin-fraud.reverse",
  input: z.object({ flagId, reason: z.enum(REVERSAL_REASONS) }).strict(),
  authorize: withSession(FRAUD_ACTORS),
  handler: (input, { scope, sessionId }, { ip }) =>
    reverseFraudFlagAward(scope, { ...input, sessionId, ip }),
});

export const suspendFraudFlagCustomerAction = defineAction({
  name: "admin-fraud.suspend-customer",
  input: z.object({ flagId, reason: note }).strict(),
  authorize: (_input, p) => requireAdminRole(FRAUD_ACTORS, p),
  handler: (input, scope, { ip }) => suspendFraudFlagCustomer(scope, { ...input, ip }),
});

export const suspendFraudFlagStaffAction = defineAction({
  name: "admin-fraud.suspend-staff",
  input: z.object({ flagId, note: note.optional() }).strict(),
  authorize: withSession(FRAUD_ACTORS),
  handler: (input, { scope, sessionId }, { ip }) =>
    suspendFraudFlagStaff(scope, { ...input, sessionId, ip }),
});

export const contactFraudFlagShopAction = defineAction({
  name: "admin-fraud.contact-shop",
  input: z.object({ flagId, message: note }).strict(),
  authorize: (_input, p) => requireAdminRole(FRAUD_ACTORS, p),
  handler: (input, scope, { ip }) => contactFraudFlagShop(scope, { ...input, ip }),
});

export const voidFraudFlagGameAction = defineAction({
  name: "admin-fraud.void-game",
  input: z.object({ flagId, note: note.optional() }).strict(),
  authorize: (_input, p) => requireAdminRole(FRAUD_ACTORS, p),
  handler: (input, scope, { ip }) => voidFraudFlagGameSession(scope, { ...input, ip }),
});

export const retryFraudFlagAction = defineAction({
  name: "admin-fraud.retry",
  input: z.object({ flagId }).strict(),
  authorize: withSession(FRAUD_ACTORS),
  handler: (input, { scope, sessionId }, { ip }) =>
    retryFlagAction(scope, { ...input, sessionId, ip }),
});
