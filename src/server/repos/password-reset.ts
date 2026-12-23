import "server-only";
import { sql } from "drizzle-orm";
import type { PasswordResetRole } from "@/lib/password-reset";
import type { AuthScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { poolFor, withScope } from "./_base";

/**
 * Password links by email for shop team members and admins (P5-14, docs/plans/fu-A-pwreset.md): the 0157 definers. The
 * identity layer opens, checks and uses a link; only the mail job may put a token on one (0158).
 */

/** Why a person may not get, or use, a link now (`password_reset_refusal`). For the audit log, never for the page. */
export type PasswordResetRefusal =
  | "unavailable"
  | "break_glass"
  | "removed_admin"
  | "admin"
  | "not_member"
  | "not_allowed"
  | "customer"
  | "no_password"
  | "two_step_recent"
  | "no_factor";

/** `password_reset_open`: `limited` is the person's own 10 in 24 h, `capped` everyone's 100. */
export type PasswordResetOpenStatus = "opened" | "limited" | "capped" | PasswordResetRefusal;

/** `admin_password_reset_open`. */
export type AdminPasswordResetOpenStatus = "opened" | "self" | PasswordResetRefusal;

/** `password_reset_token`, asked by the mail job; anything but `set` mails nothing. */
export type PasswordResetTokenStatus = "set" | "closed" | "mailed" | "late" | PasswordResetRefusal;

/** `password_reset_complete`: `reason` is for the audit log only (the page has one answer for every dead link). */
export type PasswordResetCompletion =
  | {
      status: "completed";
      reason: null;
      resetId: string;
      userId: string;
      channel: "self" | "admin";
    }
  | { status: "closed"; reason: "unknown"; resetId: null; userId: null; channel: null }
  | {
      status: "closed";
      reason: "used" | "revoked" | "expired";
      resetId: string;
      userId: string;
      channel: "self" | "admin";
    }
  | {
      status: "refused";
      reason: PasswordResetRefusal | "network";
      resetId: string;
      userId: string;
      channel: "self" | "admin";
    };

/** `password_reset_hold`: a used reset in the last 72 h, and whether a second factor was confirmed before it. */
export type PasswordResetHold = "confirmed" | "no_factor" | null;

/** A person's own request. `recent`: self-service links in the last 24 h, this one included (0 when refused for a reason). */
export async function openPasswordReset(
  scope: AuthScope,
  input: { userId: string; resetId: string },
  tx: Transaction,
): Promise<{ status: PasswordResetOpenStatus; recent: number }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ status: PasswordResetOpenStatus; recent: number }>(
        sql`SELECT * FROM public.password_reset_open(${input.userId}::uuid, ${input.resetId}::uuid)`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("openPasswordReset: no row");
  return { status: r.status, recent: r.recent };
}

/** Is this link usable now, before the slow checks of a new password? `dead`: why not and whose, for the audit log only. */
export async function passwordResetLive(
  scope: AuthScope,
  tokenHash: string,
): Promise<{
  live: boolean;
  isAdmin: boolean;
  /** Null for a live link, and for a token that was never anybody's. */
  dead: { reason: string; resetId: string; userId: string } | null;
}> {
  const rows = await poolFor(scope).execute<{
    live: boolean;
    is_admin: boolean;
    reason: string | null;
    reset_id: string | null;
    user_id: string | null;
  }>(sql`SELECT * FROM public.password_reset_live(${tokenHash})`);
  const r = [...rows][0];
  if (!r) throw new Error("passwordResetLive: no row");
  return {
    live: r.live,
    isAdmin: r.is_admin,
    dead:
      r.reason && r.reset_id && r.user_id
        ? { reason: r.reason, resetId: r.reset_id, userId: r.user_id }
        : null,
  };
}

/** The new password, the link's end and every session's, trusted device's and half-finished sign-in's, in one go. */
export async function completePasswordResetRow(
  scope: AuthScope,
  input: { tokenHash: string; passwordHash: string; adminNetwork: boolean },
  tx: Transaction,
): Promise<PasswordResetCompletion> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        status: string;
        reason: string | null;
        reset_id: string | null;
        user_id: string | null;
        channel: string | null;
      }>(
        sql`SELECT * FROM public.password_reset_complete(${input.tokenHash}, ${input.passwordHash}, ${input.adminNetwork})`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("completePasswordResetRow: no row");
  return {
    status: r.status,
    reason: r.reason,
    resetId: r.reset_id,
    userId: r.user_id,
    channel: r.channel,
  } as PasswordResetCompletion;
}

export type PasswordResetPerson = { email: string; role: PasswordResetRole };

/** Whose password was just changed: who else is told, and whose failed sign-ins are forgotten. */
export async function passwordResetPerson(
  scope: AuthScope,
  userId: string,
  tx: Transaction,
): Promise<PasswordResetPerson> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<PasswordResetPerson>(sql`
        SELECT u.email,
               CASE WHEN EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = u.id) THEN 'admin'
                    WHEN EXISTS (SELECT 1 FROM shop_staff s
                                  WHERE s.user_id = u.id AND s.active AND s.role = 'owner') THEN 'owner'
                    ELSE 'staff' END AS role
          FROM users u WHERE u.id = ${userId}::uuid`),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("passwordResetPerson: no row");
  return { email: r.email, role: r.role };
}

/** Whether a recent reset holds this person's invites back (plan rule 4). */
export async function passwordResetHold(
  scope: AuthScope,
  userId: string,
): Promise<PasswordResetHold> {
  const rows = await poolFor(scope).execute<{ hold: PasswordResetHold }>(
    sql`SELECT public.password_reset_hold(${userId}::uuid) AS hold`,
  );
  return [...rows][0]?.hold ?? null;
}

/** The mail job's token goes on the link: 30 minutes from now; the one before stops working. */
export async function setPasswordResetToken(
  scope: SystemScope,
  input: { resetId: string; tokenHash: string },
  tx: Transaction,
): Promise<PasswordResetTokenStatus> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ status: PasswordResetTokenStatus }>(
        sql`SELECT public.password_reset_token(${input.resetId}::uuid, ${input.tokenHash}) AS status`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("setPasswordResetToken: no row");
  return r.status;
}

/** A provider took the mail: the person's older links end. False: this one ended meanwhile. */
export async function markPasswordResetMailed(
  scope: SystemScope,
  resetId: string,
  tx: Transaction,
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ ok: boolean }>(sql`SELECT public.password_reset_mailed(${resetId}::uuid) AS ok`),
    tx,
  );
  return [...rows][0]?.ok === true;
}
