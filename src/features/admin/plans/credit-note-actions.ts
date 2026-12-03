"use server";

import { z } from "zod";
import { CREDIT_NOTE_INPUT } from "@/lib/credit-notes";
import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import { CREDIT_NOTE_ISSUERS, issueCreditNote } from "@/server/services/credit-notes";

/**
 * Credit notes (P2-12 step E, C-133; plan docs/phases/P2-12-plan.md §5). Admin owner/finance only (the admin gate:
 * MFA session, IP allowlist; the service checks the role again; RLS and the 0060 guard behind both). Issuing needs a
 * fresh TOTP step-up bound to the invoice [15], asked for first with `stepUpForCreditNoteAction`. Limits fail
 * closed (money records).
 */

const NO_AUTHENTICATOR =
  "Issuing a credit note needs an authenticator app on your account. Add one in Security settings, then try again.";

const withSession = async (_input: unknown, p: Principal | null) => ({
  scope: await requireAdminRole(CREDIT_NOTE_ISSUERS, p),
  sessionId: p?.sessionId,
});

export const stepUpForCreditNoteAction = defineAction({
  name: "plans.credit-note.step-up",
  input: z
    .object({
      invoiceId: z.uuid().transform((id) => id.toLowerCase()),
      code: z.string().trim().min(6).max(12),
    })
    .strict(),
  authorize: withSession,
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    try {
      await stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          invoiceId: input.invoiceId,
          purpose: "credit-note",
        },
        code: input.code,
        ip,
      });
    } catch (err) {
      if (isAppError(err) && err.message === NO_AUTHENTICATOR_MESSAGE) {
        throw new AppError("FORBIDDEN", NO_AUTHENTICATOR);
      }
      throw err;
    }
    return { confirmed: true };
  },
});

export const issueCreditNoteAction = defineAction({
  name: "plans.credit-note",
  input: CREDIT_NOTE_INPUT,
  authorize: withSession,
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: async (input, { scope, sessionId }, { ip }) => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    return issueCreditNote(scope, input, { sessionId, ip });
  },
});
