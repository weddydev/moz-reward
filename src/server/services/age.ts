import "server-only";
import { AGE_MESSAGES, type AgeClearReason, type YearMonth } from "@/lib/age";
import type { AdminScope, CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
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
import { limitOrThrow, userKey } from "@/server/security/rate-limit";
import { CUSTOMER_ACTORS } from "@/server/services/admin-customers";
import { audit } from "@/server/services/audit";

/**
 * P4-03 18+ confirmation (PRODUCT §3, §13; COMPLIANCE §7; plan `docs/phases/P4-03-plan.md` §4, §9 MUST 5–8, SHOULD
 * 3). The customer tells us their birth month and year once; `customer_confirm_adult` checks it against this London
 * month and keeps only the flag and its date (18 or over) or the date of an under-18 answer (12-month lock). The
 * month and year are never stored, logged, audited or sent back. Not behind the `marketplace` flag (plan D4): the
 * same flag unlocks age-restricted offers, 18+ announcements, review help and the leaderboard name.
 */

export { AGE_MESSAGES };

/** What the customer's answer led to; the age sheet shows the matching message (or carries on). */
export type ConfirmAdultResult = {
  outcome: "confirmed" | "already" | "under_18" | "under_13" | "locked";
};

/** Answers per customer per hour, failing closed: the age check and joining (IC-4, M5) count in one bucket. */
export const AGE_ANSWERS = { max: 10, windowSec: 3600, failMode: "closed" } as const;

/** Counts an answer given outside `age.confirm` in that action's own bucket. */
export async function countAgeAnswer(scope: CustomerScope): Promise<void> {
  const { max, windowSec, failMode } = AGE_ANSWERS;
  const key = userKey("action:age.confirm", scope.userId);
  await limitOrThrow({ key, max, windowSec, onError: failMode });
}

/** With `tx` the answer is part of that transaction: a caller that throws on a refusal keeps nothing of it. */
export async function confirmAdult(
  scope: CustomerScope,
  born: YearMonth,
  tx?: Transaction,
): Promise<ConfirmAdultResult> {
  const outcome = await confirmAdultInDb(scope, born, tx);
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

/**
 * The caller's own 18+ state: confirmed, or locked by an under-18 answer until 12 months after it (the lock end comes
 * from SQL, counted as the definer counts it).
 */
export function readOwnAge(scope: CustomerScope): Promise<OwnAgeState> {
  return readOwnAgeState(scope);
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
