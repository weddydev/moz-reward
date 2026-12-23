"use server";

import { auditRangeGiven } from "@/lib/audit-log";
import { type PasskeyStepUpOptions, stepUpProofOf } from "@/lib/step-up-proof";
import { defineAction } from "@/server/actionTemplate";
import { stepUp } from "@/server/auth/step-up-proof";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError } from "@/server/errors";
import { AUDIT_LOG_MESSAGES, auditFiltersHash, exportFilters } from "@/server/services/audit-log";
import { auditExportStepUpInput } from "./input";

/**
 * The audit export's step-up (P2-15 plan §1, §3; design check MEDIUM 2): admin owner only (requireAdminRole: MFA
 * session, IP allowlist C-24). A right code stores one single-use grant bound to this session and the SHA-256 of the
 * exact filters; the export route uses it up. Over 92 days is refused here too, before a code is spent.
 */

const STEP_UP_NO_AUTHENTICATOR =
  "This needs an authenticator app on your account. Add one in Security settings, then try again.";

export const stepUpForAuditExportAction = defineAction({
  name: "audit.export.step-up",
  input: auditExportStepUpInput,
  authorize: async (_input: unknown, p: Principal | null) => ({
    scope: await requireAdminRole(["owner"], p),
    sessionId: p?.sessionId,
  }),
  handler: async (
    input,
    { scope, sessionId },
    { ip },
  ): Promise<{ confirmed: true } | PasskeyStepUpOptions> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    const params = Object.fromEntries(new URLSearchParams(input.query));
    // Both days must be named (the page always sends them): a default range is today's, so a passkey's two calls either
    // side of UK midnight would have different targets. Refused before a challenge or a code is spent.
    if (!auditRangeGiven(params)) throw new AppError("VALIDATION", AUDIT_LOG_MESSAGES.noDates);
    const filters = exportFilters(params, new Date());
    return stepUp({
      target: {
        sessionId,
        userId: scope.userId,
        filtersHash: auditFiltersHash(filters),
        purpose: "audit-export",
      },
      proof: stepUpProofOf(input),
      ip,
      noAuthenticator: STEP_UP_NO_AUTHENTICATOR,
    });
  },
});
