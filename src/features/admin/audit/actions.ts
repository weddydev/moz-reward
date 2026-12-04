"use server";

import { defineAction } from "@/server/actionTemplate";
import { NO_AUTHENTICATOR_MESSAGE, stepUpWithTotp } from "@/server/auth/step-up";
import { requireAdminRole } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import { AppError, isAppError } from "@/server/errors";
import { auditFiltersHash, exportFilters } from "@/server/services/audit-log";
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
  handler: async (input, { scope, sessionId }, { ip }): Promise<{ confirmed: true }> => {
    if (!sessionId) throw new AppError("REAUTH_REQUIRED");
    const filters = exportFilters(Object.fromEntries(new URLSearchParams(input.query)), new Date());
    try {
      await stepUpWithTotp({
        target: {
          sessionId,
          userId: scope.userId,
          filtersHash: auditFiltersHash(filters),
          purpose: "audit-export",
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
