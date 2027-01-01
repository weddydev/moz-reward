import "server-only";
import { newId } from "@/lib/id";
import {
  type StaffResetCheck,
  staffResetCheckAllowed,
  staffResetCheckFits,
  staffResetTarget,
} from "@/lib/staff-second-factor";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { PG, pgError } from "@/server/db/pg-error";
import { AppError, type AppErrorCode, isAppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  otherOwnersToTell,
  resetStaffSecondFactorRow,
  staffRoleAt,
  type StaffResetStatus,
} from "@/server/repos/staff-second-factor";
import { newInviteToken } from "@/server/security/invite-token";
import { limitOrThrow } from "@/server/security/rate-limit";
import { queueOwnerAlerts } from "./admin-owner-alerts";
import { audit, auditAs } from "./audit";

/*
 * "Reset two-step" for a shop owner or staff member (P5-14; docs/plans/fu-A-mfareset.md rules 1–3 and 6–8). Admin owner
 * only: the action, the check here, then the definer. One transaction: the factors, passkeys, trusted devices and
 * sessions go (0153 §5), the mails and the developers' alert are queued (ids only; the link's token is made when it is
 * mailed), the audit row keeps both answers of the identity check, and the step-up for this person at this shop is used
 * up last: no grant, nothing kept. Every refusal is audited with its reason and changes nothing.
 *
 * Limits (rule 7) fail closed. The admin's own are counted first; the person's and the platform's only once the step-up
 * is spent, so a session without the authenticator can't use up everybody's. The definer counts the 24 h ones again.
 */
const HOUR = 60 * 60;
const DAY = 24 * HOUR;
export const STAFF_RESET_LIMITS = {
  adminHour: { max: 5, windowSec: HOUR },
  adminDay: { max: 10, windowSec: DAY },
  person: { max: 3, windowSec: DAY },
  platform: { max: 20, windowSec: DAY },
} as const;

export const STAFF_RESET_LIMIT_KEYS = {
  adminHour: (adminId: string) => `staff-2fa-reset:admin-hour:${adminId}`,
  adminDay: (adminId: string) => `staff-2fa-reset:admin-day:${adminId}`,
  person: (userId: string) => `staff-2fa-reset:person:${userId}`,
  platform: () => "staff-2fa-reset:platform",
} as const;

export const STAFF_RESET_MESSAGES = {
  self: "You can't reset your own two-step verification.",
  admin: "They're also on the admin team, so their two-step can't be reset here.",
  not_member: "They aren't an active member of this shop's team.",
  owner_elsewhere: "They own another shop. Reset their two-step from that shop's page.",
  unavailable: "This account is blocked or being deleted, so its two-step can't be reset.",
  password_reset:
    "Their password was reset by email in the last 3 days, so their two-step can't be reset yet.",
  shop_closed: "This shop closed more than 30 days ago, so its team can't sign in.",
  limited: "Too many two-step resets in the last 24 hours. Please try again tomorrow.",
  busy: "Something else changed at the same moment, so nothing was reset. Please try again.",
  check: "Don't ring that number. Check in person, or through a contact you already knew.",
  checkRole:
    "That check isn't for their role in this shop. Reload the page and choose how you checked them.",
  stepUp: "Please confirm it's you with your authenticator app first.",
} as const;

export type StaffResetRefusal =
  Exclude<StaffResetStatus, "reset"> | "not_owner" | "check" | "step_up" | "busy" | "service_down";

/** A refusal and why, for the audit row; the caller sees only the AppError. */
class ResetRefused extends AppError {
  constructor(
    readonly reason: StaffResetRefusal,
    code: AppErrorCode,
    message?: string,
    fieldErrors?: Record<string, string[]>,
  ) {
    super(code, message, fieldErrors);
  }
}

const refusedStatus = (status: Exclude<StaffResetStatus, "reset">): ResetRefused =>
  new ResetRefused(
    status,
    status === "limited" ? "RATE_LIMITED" : status === "not_member" ? "NOT_FOUND" : "VALIDATION",
    STAFF_RESET_MESSAGES[status],
  );

/** An owner's invite to the same address slipped in (23505), or two changes locked each other out: try again. */
const BUSY = new Set<string>([PG.UNIQUE_VIOLATION, "40001", "40P01"]);

/** Why it was refused; null for a real error, which goes on as it is. */
function refusalOf(err: unknown): StaffResetRefusal | null {
  if (err instanceof ResetRefused) return err.reason;
  if (!isAppError(err)) return null;
  if (err.code === "RATE_LIMITED") return "limited";
  return err.code === "UNAVAILABLE" ? "service_down" : null;
}

export type StaffResetInput = {
  shopId: string;
  userId: string;
  /** Rule 2: is the application's number the lost phone, or its SIM swapped or moved (or nobody is sure)? */
  numberLost: boolean;
  checkedBy: StaffResetCheck;
  sessionId: string | undefined;
  ip: string;
};

// admin-scope: an audited reset of one shop member's second factor, behind a step-up bound to that person and shop
export async function resetStaffSecondFactor(
  scope: AdminScope,
  input: StaffResetInput,
): Promise<{ reset: true; otherShops: number }> {
  try {
    return await reset(scope, input);
  } catch (raw) {
    const code = pgError(raw).code;
    const err =
      code && BUSY.has(code)
        ? new ResetRefused("busy", "CONFLICT", STAFF_RESET_MESSAGES.busy)
        : raw;
    const reason = refusalOf(err);
    if (reason) await auditRefusal(scope, input, reason);
    throw err;
  }
}

// admin-scope: the reset itself (its caller's reason above), every row written audited in this transaction
async function reset(
  scope: AdminScope,
  input: StaffResetInput,
): Promise<{ reset: true; otherShops: number }> {
  const { shopId, userId, numberLost, checkedBy } = input;
  if (scope.role !== "owner") throw new ResetRefused("not_owner", "FORBIDDEN");
  if (userId === scope.userId) throw refusedStatus("self");
  if (!staffResetCheckAllowed(checkedBy, numberLost)) {
    throw new ResetRefused("check", "VALIDATION", STAFF_RESET_MESSAGES.check, {
      checkedBy: [STAFF_RESET_MESSAGES.check],
    });
  }
  await limit("adminHour", scope.userId);
  await limit("adminDay", scope.userId);
  // Stored as the link's first hash, never mailed: the job makes the token it sends.
  const { hash } = newInviteToken();
  const inviteId = newId();
  return transaction(scope, async (tx) => {
    const r = await resetStaffSecondFactorRow(
      scope,
      { shopId, userId, inviteId, tokenHash: hash },
      tx,
    );
    if (r.status !== "reset") throw refusedStatus(r.status);
    const targetRole = await staffRoleAt(scope, { shopId, userId }, tx);
    if (!targetRole || !staffResetCheckFits(targetRole, checkedBy, numberLost)) {
      throw new ResetRefused("check", "VALIDATION", STAFF_RESET_MESSAGES.checkRole, {
        checkedBy: [STAFF_RESET_MESSAGES.checkRole],
      });
    }
    await queueMails(scope, tx, input, inviteId);
    await audit(tx, {
      actor: scope,
      action: "staff.second_factor_reset",
      entity: "user",
      entityId: userId,
      meta: {
        shopId,
        inviteId,
        numberLost,
        checkedBy,
        targetRole,
        revokedInvites: r.revokedInvites,
        otherShops: r.otherShops,
      },
      ip: input.ip,
    });
    await requireStepUp(scope, input);
    await limit("person", userId);
    await limit("platform", "");
    return { reset: true as const, otherShops: r.otherShops };
  });
}

/** Rule 6: the link to the person; a notice to the shops' other owners and the other admin owners; the developers. */
async function queueMails(
  scope: AdminScope,
  tx: Transaction,
  input: StaffResetInput,
  inviteId: string,
): Promise<void> {
  const { shopId, userId, numberLost, checkedBy } = input;
  await writeOutbox(scope, tx, "email", "staff-second-factor-link", { inviteId });
  for (const o of await otherOwnersToTell(scope, { shopId, userId }, tx)) {
    await writeOutbox(scope, tx, "email", "staff-second-factor-notice", {
      ownerId: o.ownerId,
      shopId: o.shopId,
      userId,
    });
  }
  await queueOwnerAlerts(scope, tx, "staff_second_factor_reset", [scope.userId]);
  await writeOutbox(scope, tx, "email", "staff-second-factor-alert", {
    shopId,
    userId,
    inviteId,
    numberLost,
    checkedBy,
    at: new Date().toISOString(),
  });
}

async function requireStepUp(scope: AdminScope, input: StaffResetInput): Promise<void> {
  const granted =
    input.sessionId !== undefined &&
    (await consumeStepUp({
      sessionId: input.sessionId,
      userId: scope.userId,
      staffResetTarget: staffResetTarget(input.shopId, input.userId),
      purpose: "staff-2fa-reset",
    }));
  if (!granted) throw new ResetRefused("step_up", "MFA_REQUIRED", STAFF_RESET_MESSAGES.stepUp);
}

const limit = (kind: keyof typeof STAFF_RESET_LIMITS, id: string) =>
  limitOrThrow({
    key: STAFF_RESET_LIMIT_KEYS[kind](id),
    ...STAFF_RESET_LIMITS[kind],
    onError: "closed",
  });

/** Its own transaction (the reset's is gone). The refusal stands whether or not it can be written. */
async function auditRefusal(
  scope: AdminScope,
  input: StaffResetInput,
  reason: StaffResetRefusal,
): Promise<void> {
  try {
    await auditAs(scope, {
      action: "staff.second_factor_reset_refused",
      entity: "user",
      entityId: input.userId,
      meta: { shopId: input.shopId, reason },
      ip: input.ip,
    });
  } catch (err) {
    log().error({ err, reason }, "two-step reset refused, audit row not written");
  }
}
