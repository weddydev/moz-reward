import "server-only";
import type { AgeClearReason, YearMonth } from "@/lib/age";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { adminRead, transaction } from "@/server/repos/_base";
import {
  type AdminAgeCheck,
  confirmAdultInDb,
  deleteAgeRefusal,
  type OwnAgeState,
  readAgeCheckOf,
  readOwnAgeState,
} from "@/server/repos/age";
import { CUSTOMER_ACTORS } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";

/**
 * P4-03 18+ confirmation (PRODUCT §3, §13; COMPLIANCE §7; plan `docs/phases/P4-03-plan.md` §4, §9 MUST 5–8, SHOULD
 * 3). The customer tells us their birth month and year once; `customer_confirm_adult` checks it against this London
 * month and keeps only the flag and its date (18 or over) or the date of an under-18 answer (12-month lock). The
 * month and year are never stored, logged, audited or sent back. Not behind the `marketplace` flag (plan D4): the
 * same flag unlocks age-restricted offers, 18+ announcements, review help and the leaderboard name.
 */

export const AGE_MESSAGES = {
  under18:
    "Selling and contacting sellers on the Market are for people aged 18 or over. You can still browse listings.",
  under13: "Moz Rewards is for people aged 13 or over.",
  invalid: "Please choose the month and year you were born.",
  noRefusal: "This account has no under-18 answer to clear.",
} as const;

/** What the customer's answer led to; the age sheet shows the matching message (or carries on). */
export type ConfirmAdultResult = {
  outcome: "confirmed" | "already" | "under_18" | "under_13" | "locked";
};

export async function confirmAdult(
  scope: CustomerScope,
  born: YearMonth,
): Promise<ConfirmAdultResult> {
  const outcome = await confirmAdultInDb(scope, born);
  switch (outcome) {
    case "confirmed":
    case "already":
    case "under_18":
    case "under_13":
    case "locked":
      return { outcome };
    case "invalid":
      throw new AppError("VALIDATION", AGE_MESSAGES.invalid, { year: [AGE_MESSAGES.invalid] });
    case "forbidden":
      throw new AppError("FORBIDDEN");
  }
}

/** The caller's own 18+ state: confirmed, or locked by an under-18 answer until 12 months after it. */
export async function readOwnAge(
  scope: CustomerScope,
): Promise<OwnAgeState & { lockedUntil: Date | null }> {
  const state = await readOwnAgeState(scope);
  if (!state.refusedAt) return { ...state, lockedUntil: null };
  const until = new Date(state.refusedAt);
  until.setUTCFullYear(until.getUTCFullYear() + 1);
  return { ...state, lockedUntil: until.getTime() > Date.now() ? until : null };
}

function requireCustomerActor(scope: AdminScope): void {
  if (!CUSTOMER_ACTORS.includes(scope.role)) throw new AppError("FORBIDDEN");
}

/** One account's 18+ date and under-18 answer date for support (§9 SHOULD 3): admin Owner or Support, audited. */
// admin-scope: an audited read of the one account named
export async function readAdminAgeCheck(scope: AdminScope, userId: string): Promise<AdminAgeCheck> {
  requireCustomerActor(scope);
  return adminRead(
    scope,
    { entity: "user", entityId: userId, reason: "customers.age_check" },
    (tx) => readAgeCheckOf(scope, tx, userId),
  );
}

/**
 * Clears an under-18 answer, so the customer may answer again (plan D2, §9 SHOULD 3): admin Owner or Support; the
 * audit row holds the reason code only (no free text, no birth data). Never sets the 18+ flag (D5).
 */
// admin-scope: an audited write on the one account named
export async function clearAgeRefusal(
  scope: AdminScope,
  input: { userId: string; reason: AgeClearReason; ip: string },
): Promise<{ cleared: true }> {
  requireCustomerActor(scope);
  await transaction(scope, async (tx) => {
    if (!(await deleteAgeRefusal(scope, tx, input.userId))) {
      throw new AppError("NOT_FOUND", AGE_MESSAGES.noRefusal);
    }
    await audit(tx, {
      actor: scope,
      action: "customer.age_refusal_cleared",
      entity: "user",
      entityId: input.userId,
      meta: { reason: input.reason },
      ip: input.ip,
    });
  });
  return { cleared: true };
}
