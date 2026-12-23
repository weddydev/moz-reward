import "server-only";
import { newId } from "@/lib/id";
import { passwordLinkCheckFits, type PasswordResetRole } from "@/lib/password-reset";
import type { StaffResetCheck } from "@/lib/staff-second-factor";
import { consumeStepUp } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import { AppError, type AppErrorCode, isAppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  type AdminPasswordResetOpenStatus,
  openAdminPasswordReset,
  passwordLinkPerson,
} from "@/server/repos/password-reset";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit, auditAs } from "./audit";

/*
 * "Send password link" (P5-14, docs/plans/fu-A-pwreset.md rules 1, 4, 8 and 10): an admin owner sends another admin, or
 * someone on a shop's team, a link to choose a new password. One transaction: the definer's checks and the link's row
 * (0157), the queued mail (ids only; its job makes the token, so the link is never here or in the answer), the audit row
 * with how the person was checked, and the step-up for this person, used up last: no grant, nothing kept. Every refusal
 * is audited with its reason and changes nothing. Using the link, and who hears of it: auth/password-reset.ts.
 *
 * It counts towards none of the public form's caps. Its own limit, per admin owner, fails closed.
 */
export const PASSWORD_LINK_LIMIT = { max: 5, windowSec: 60 * 60 } as const;
export const passwordLinkLimitKey = (adminId: string): string => `password-link:admin:${adminId}`;

export const PASSWORD_LINK_MESSAGES = {
  self: "You can't send yourself a password link. Ask another admin owner.",
  break_glass:
    "The break-glass account's password can't be changed here. It's managed on the server (see the runbook).",
  removed_admin: "They were removed from the admin team, so they can't have a password link.",
  not_admin: "That person isn't an active admin.",
  admin_here: "They're also on the admin team. Send their password link from the Team page.",
  not_member: "They aren't an active member of this shop's team.",
  owner_elsewhere: "They own another shop. Send their password link from that shop's page.",
  unavailable: "This account is blocked or being deleted, so it can't have a password link.",
  no_password: "They haven't chosen a password yet, so there's none to change.",
  two_step_recent:
    "Their two-step was reset in the last 3 days, so they can't have a password link yet.",
  no_factor: "They haven't set up two-step verification, so they can't have a password link.",
  busy: "Something else changed at the same moment, so nothing was sent. Please try again.",
  check:
    "That check isn't for their role. Reload the page and choose how you checked who they are.",
  stepUp: "Please confirm it's you with your authenticator app first.",
} as const;

type Closed = Exclude<AdminPasswordResetOpenStatus, "opened">;
export type PasswordLinkRefusal =
  | Closed
  | "not_owner"
  | "not_admin"
  | "admin_here"
  | "owner_elsewhere"
  | "check"
  | "step_up"
  | "limited"
  | "busy"
  | "service_down";

/** A refusal and why, for the audit row; the caller sees only the AppError. */
class LinkRefused extends AppError {
  constructor(
    readonly reason: PasswordLinkRefusal,
    code: AppErrorCode,
    message?: string,
    fieldErrors?: Record<string, string[]>,
  ) {
    super(code, message, fieldErrors);
  }
}

/** The definer's answers in the words of the page that asked. */
function closed(status: Closed, fromShop: boolean): LinkRefused {
  switch (status) {
    case "not_member":
      return fromShop
        ? new LinkRefused("not_member", "NOT_FOUND", PASSWORD_LINK_MESSAGES.not_member)
        : new LinkRefused("not_admin", "NOT_FOUND", PASSWORD_LINK_MESSAGES.not_admin);
    case "not_allowed":
      return new LinkRefused("not_allowed", "FORBIDDEN");
    // Neither can come back for someone on a team that an admin sends a link to.
    case "customer":
    case "admin":
      return new LinkRefused(status, "VALIDATION", PASSWORD_LINK_MESSAGES.unavailable);
    case "self":
    case "break_glass":
    case "removed_admin":
    case "unavailable":
    case "no_password":
    case "two_step_recent":
    case "no_factor":
      return new LinkRefused(status, "VALIDATION", PASSWORD_LINK_MESSAGES[status]);
  }
}

/** Two admin owners acting on each other at once lock each other out (each holds its target's account): try again. */
const BUSY = new Set<string>(["40001", "40P01"]);

/** Why it was refused; null for a real error, which goes on as it is. */
function refusalOf(err: unknown): PasswordLinkRefusal | null {
  if (err instanceof LinkRefused) return err.reason;
  if (!isAppError(err)) return null;
  if (err.code === "RATE_LIMITED") return "limited";
  return err.code === "UNAVAILABLE" ? "service_down" : null;
}

export type PasswordLinkInput = {
  userId: string;
  /** The shop whose page it is sent from; null on the admin Team page. */
  shopId: string | null;
  checkedBy: StaffResetCheck;
  sessionId: string | undefined;
  ip: string;
};

// admin-scope: an audited password link to one admin or shop team member, behind a step-up bound to that person
export async function sendPasswordLink(
  scope: AdminScope,
  input: PasswordLinkInput,
): Promise<{ queued: true }> {
  try {
    return await send(scope, input);
  } catch (raw) {
    const code = pgError(raw).code;
    const err =
      code && BUSY.has(code)
        ? new LinkRefused("busy", "CONFLICT", PASSWORD_LINK_MESSAGES.busy)
        : raw;
    const reason = refusalOf(err);
    if (reason) await auditRefusal(scope, input, reason);
    throw err;
  }
}

// admin-scope: the link itself (its caller's reason above), every row written audited in this transaction
async function send(scope: AdminScope, input: PasswordLinkInput): Promise<{ queued: true }> {
  const { userId, shopId, checkedBy } = input;
  if (scope.role !== "owner") throw new LinkRefused("not_owner", "FORBIDDEN");
  await limitOrThrow({
    key: passwordLinkLimitKey(scope.userId),
    ...PASSWORD_LINK_LIMIT,
    onError: "closed",
  });
  const resetId = newId();
  return transaction(scope, async (tx) => {
    const status = await openAdminPasswordReset(scope, { userId, resetId }, tx);
    if (status !== "opened") throw closed(status, shopId !== null);
    const targetRole = await roleHere(scope, input, tx);
    if (!passwordLinkCheckFits(targetRole, checkedBy)) {
      throw new LinkRefused("check", "VALIDATION", PASSWORD_LINK_MESSAGES.check, {
        checkedBy: [PASSWORD_LINK_MESSAGES.check],
      });
    }
    await writeOutbox(scope, tx, "email", "password-reset-admin-link", { resetId, userId });
    await audit(tx, {
      actor: scope,
      action: "admin.password_reset_sent",
      entity: "user",
      entityId: userId,
      meta: { resetId, shopId, checkedBy, targetRole },
      ip: input.ip,
    });
    await requireStepUp(scope, input);
    return { queued: true as const };
  });
}

/**
 * Each page sends to its own people: the Team page to admins, a shop's page to its active team, and never to an admin.
 * An owner of another shop gets theirs from that shop's page, as with a two-step reset: here, an owner's word would do.
 */
// admin-scope: reads the one person the audited link is for, inside its transaction
async function roleHere(
  scope: AdminScope,
  { userId, shopId }: PasswordLinkInput,
  tx: Transaction,
): Promise<PasswordResetRole> {
  const { isAdmin, shopRole, ownerElsewhere } = await passwordLinkPerson(
    scope,
    { userId, shopId },
    tx,
  );
  if (shopId === null) {
    if (!isAdmin) throw closed("not_member", false);
    return "admin";
  }
  if (!shopRole) throw closed("not_member", true);
  if (isAdmin) throw new LinkRefused("admin_here", "VALIDATION", PASSWORD_LINK_MESSAGES.admin_here);
  if (shopRole === "staff" && ownerElsewhere) {
    throw new LinkRefused("owner_elsewhere", "VALIDATION", PASSWORD_LINK_MESSAGES.owner_elsewhere);
  }
  return shopRole;
}

async function requireStepUp(scope: AdminScope, input: PasswordLinkInput): Promise<void> {
  const granted =
    input.sessionId !== undefined &&
    (await consumeStepUp({
      sessionId: input.sessionId,
      userId: scope.userId,
      passwordLinkFor: input.userId,
      purpose: "admin-password-reset",
    }));
  if (!granted) throw new LinkRefused("step_up", "MFA_REQUIRED", PASSWORD_LINK_MESSAGES.stepUp);
}

/** Its own transaction (the link's is gone). The refusal stands whether or not it can be written. */
async function auditRefusal(
  scope: AdminScope,
  input: PasswordLinkInput,
  reason: PasswordLinkRefusal,
): Promise<void> {
  try {
    await auditAs(scope, {
      action: "auth.password_reset_refused",
      entity: "user",
      entityId: input.userId,
      meta: { reason, shopId: input.shopId },
      ip: input.ip,
    });
  } catch (err) {
    log().error({ err, reason }, "password link refused, audit row not written");
  }
}
