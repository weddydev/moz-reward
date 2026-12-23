import "server-only";
import { sql } from "drizzle-orm";
import type { PasswordLink, PasswordResetRole } from "@/lib/password-reset";
import { PASSWORD_RESET_MINUTES } from "@/lib/password-reset";
import type { AdminScope, AuthScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { poolFor, withScope } from "./_base";

/**
 * Password links by email for shop team members and admins (P5-14, docs/plans/fu-A-pwreset.md): the 0157 definers. The
 * identity layer opens, checks and uses a link; only the mail job may put a token on one (0158). An admin owner opens one
 * for someone else (0159); the web roles never read the table, so the admin pages read the audit log. The mail job reads
 * whose a link is, and who sent it, from the table itself (0159).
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

/**
 * The mailbox a link goes to: the address of the person on the link's own row, and only if the job's payload names the
 * same person and the same sender (`sentBy`: the admin owner whose job it is, null for a link the person asked for).
 * A request can write payloads and audit rows, so neither is believed on whose link this is. Null: not that link.
 */
export async function passwordLinkMailbox(
  scope: SystemScope,
  input: { resetId: string; userId: string; sentBy: string | null },
  tx: Transaction,
): Promise<string | null> {
  const { resetId, userId, sentBy } = input;
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ email: string }>(sql`
        SELECT u.email FROM password_resets r JOIN users u ON u.id = r.user_id
         WHERE r.id = ${resetId}::uuid AND r.user_id = ${userId}::uuid
           AND ${
             sentBy === null
               ? sql`r.channel = 'self'`
               : sql`r.channel = 'admin' AND r.requested_by = ${sentBy}::uuid`
           }`),
    tx,
  );
  return [...rows][0]?.email ?? null;
}

/** The admin owner who sent a link; null for one the person asked for, and once the sender's account is gone. */
export async function passwordLinkSender(
  scope: SystemScope,
  resetId: string,
): Promise<string | null> {
  const rows = await poolFor(scope).execute<{ requested_by: string | null }>(
    sql`SELECT requested_by FROM password_resets WHERE id = ${resetId}::uuid`,
  );
  return [...rows][0]?.requested_by ?? null;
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

// ── "Send password link" (step D) ──────────────────────────────────────────────────────────────────────────────
/** `admin_password_reset_open`: every check on the sender and the person, and the new link's row. */
// admin-scope: the definer checks the caller is an active admin owner and who the person is
export async function openAdminPasswordReset(
  scope: AdminScope,
  input: { userId: string; resetId: string },
  tx: Transaction,
): Promise<AdminPasswordResetOpenStatus> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ status: AdminPasswordResetOpenStatus }>(
        sql`SELECT public.admin_password_reset_open(${input.userId}::uuid, ${input.resetId}::uuid) AS status`,
      ),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("openAdminPasswordReset: no row");
  return r.status;
}

/**
 * Whether the person is on the admin team, their role at that shop, and whether they own another one; read after the
 * definer locked both rows.
 */
// admin-scope: the one person an audited password link is for, inside its transaction
export async function passwordLinkPerson(
  scope: AdminScope,
  input: { userId: string; shopId: string | null },
  tx: Transaction,
): Promise<{ isAdmin: boolean; shopRole: "owner" | "staff" | null; ownerElsewhere: boolean }> {
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        is_admin: boolean;
        shop_role: "owner" | "staff" | null;
        owner_elsewhere: boolean;
      }>(sql`
        SELECT EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = ${input.userId}::uuid) AS is_admin,
               (SELECT s.role FROM shop_staff s WHERE s.user_id = ${input.userId}::uuid
                   AND s.shop_id = ${input.shopId}::uuid AND s.active) AS shop_role,
               EXISTS (SELECT 1 FROM shop_staff o WHERE o.user_id = ${input.userId}::uuid
                   AND o.shop_id <> ${input.shopId}::uuid AND o.role = 'owner' AND o.active) AS owner_elsewhere`),
    tx,
  );
  const r = [...rows][0];
  if (!r) throw new Error("passwordLinkPerson: no row");
  return { isAdmin: r.is_admin, shopRole: r.shop_role, ownerElsewhere: r.owner_elsewhere };
}

/**
 * The last link an admin sent each of these people in 24 h, from the audit log. Left out once something else ended it: a
 * two-step reset, or a newer link of the person's own. Its 30 minutes run from the token's audit row, written in the
 * transaction that set them.
 */
// admin-scope: people on a page the admin owner is reading, inside its audited adminRead
export async function listAdminPasswordLinks(
  scope: AdminScope,
  tx: Transaction,
  userIds: readonly string[],
): Promise<Map<string, PasswordLink>> {
  if (userIds.length === 0) return new Map();
  const ids = sql.join(
    userIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        user_id: string;
        asked_at: Date | string;
        expires_at: Date | string | null;
        mailed: boolean;
        refused: boolean;
        used: boolean;
      }>(sql`
        WITH sent AS (
          SELECT DISTINCT ON (a.entity_id) a.entity_id AS user_id, a.at AS asked_at, a.meta->>'resetId' AS reset_id
            FROM audit_logs a
           WHERE a.entity = 'user' AND a.entity_id IN (${ids}) AND a.action = 'admin.password_reset_sent'
             AND a.at > now() - interval '24 hours'
           ORDER BY a.entity_id, a.at DESC)
        SELECT s.user_id, s.asked_at, l.made_at + make_interval(mins => ${PASSWORD_RESET_MINUTES}::int) AS expires_at,
               l.mailed, l.refused, l.used
          FROM sent s
          CROSS JOIN LATERAL (
            SELECT max(e.at) FILTER (WHERE e.action = 'auth.password_reset_link_made'
                                       AND e.meta->>'resetId' = s.reset_id) AS made_at,
                   count(*) FILTER (WHERE e.action = 'auth.password_reset_link_sent'
                                      AND e.meta->>'resetId' = s.reset_id) > 0 AS mailed,
                   count(*) FILTER (WHERE e.action = 'auth.password_reset_refused'
                                      AND e.meta->>'resetId' = s.reset_id) > 0 AS refused,
                   count(*) FILTER (WHERE e.action = 'auth.password_reset_completed') > 0 AS used,
                   count(*) FILTER (WHERE e.action IN ('staff.second_factor_reset', 'admin.second_factor_reset')
                                       OR (e.action = 'auth.password_reset_link_sent'
                                           AND e.meta->>'resetId' <> s.reset_id)) > 0 AS ended
              FROM audit_logs e
             WHERE e.entity IN ('user', 'admin_member') AND e.entity_id = s.user_id AND e.at >= s.asked_at) l
         WHERE l.used OR NOT l.ended`),
    tx,
  );
  return new Map(
    [...rows].map((r) => [
      r.user_id,
      {
        askedAt: new Date(r.asked_at),
        expiresAt: r.expires_at === null ? null : new Date(r.expires_at),
        mailed: r.mailed,
        refused: r.refused,
        used: r.used,
      },
    ]),
  );
}
