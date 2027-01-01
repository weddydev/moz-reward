import "server-only";
import type { AdminOwnerAlert, AdminTeamRole } from "@/lib/admin-team";
import { inviteUrl } from "@/lib/staff-invite";
import { type AdminScope, systemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  readAdminInvite,
  readOtherOwnerEmails,
  readOwnerAlertEmail,
  rotateAdminInviteToken,
} from "@/server/repos/admin-team";
import { readUserFirstName, userEmailById } from "@/server/repos/users";
import { newInviteToken } from "@/server/security/invite-token";
import { audit } from "@/server/services/audit";
import { JobDeferral } from "./defer";

/*
 * The admin team's mail jobs (P2-15; plan §2, design check MEDIUM 9). Kept apart from services/admin-team.ts on
 * purpose: the worker imports this, and admin-team.ts reaches the identity layer (step-up), a native module the
 * worker bundle must not load (worker-process test). Every payload holds ids only; addresses are read at send time
 * and an invite's link token is minted here, when it is mailed (never in the outbox or Redis).
 */

const READ = systemScope("job email:admin-team: read the recipient's address at send time");

/**
 * Job `email:admin-invite`: the invite (`join`) or the re-enrolment link after a second-factor reset (`reenrol`).
 * Runs as the owner who queued it (RLS: an active admin owner). Still open → a fresh token (the one stored when it
 * was queued was never mailed; the old link dies), audited as made, then the mail, audited as emailed once a provider
 * took it (P5-14). Closed, or the producer no longer an owner → nothing to send.
 */
// admin-scope: the one admin team invite this job was queued for, read and re-sent (audited) as the queuing owner
export async function sendAdminInviteMail(
  scope: TenantScope,
  inviteId: string,
  /** The inviter's first name (the worker reads it on its system pool; E2E's test hook, which has none, injects). */
  deps: { inviterName?: (userId: string) => Promise<string> } = {},
): Promise<"sent" | "skipped"> {
  if (scope.kind !== "admin" || scope.role !== "owner") {
    log().warn(
      { inviteId, scope: scope.kind },
      "admin invite mail skipped: producer is not an admin owner",
    );
    return "skipped";
  }
  const existing = await transaction(scope, (tx) => readAdminInvite(scope, inviteId, tx));
  if (!existing || existing.acceptedAt || existing.revokedAt) {
    log().info({ inviteId }, "admin invite mail skipped: no longer open");
    return "skipped";
  }
  const template = existing.kind === "reenrol" ? "admin-second-factor-reset" : "admin-invite";
  let made: { id: string; kind: string; sendCount: number } | null = null;
  await sendTemplateFromJob(template, existing.email, async () => {
    const { token, hash } = newInviteToken();
    const row = await transaction(scope, async (tx) => {
      const rotated = await rotateAdminInviteToken(scope, inviteId, hash, tx);
      if (rotated) {
        await audit(tx, {
          actor: scope,
          action: "admin.invite_link_made",
          entity: "admin_invite",
          entityId: rotated.id,
          meta: { kind: rotated.kind, sendCount: rotated.sendCount },
        });
      }
      return rotated;
    });
    if (!row) throw new AppError("NOT_FOUND"); // closed in between: the retry finds it closed and stops
    made = row;
    const url = inviteUrl(env().APP_URL, token);
    if (template === "admin-second-factor-reset") return { url };
    const inviter = await (deps.inviterName ?? userName)(scope.userId);
    return { url, role: row.role, inviterName: inviter };
  });
  await recordSent(scope, made);
  return "sent";
}

/** Only once a provider took the mail; if it can't be written, the job runs again and mails a new link. */
// admin-scope: the audit row of one admin invite's mail, as the owner who queued it
async function recordSent(
  scope: AdminScope,
  row: { id: string; kind: string; sendCount: number } | null,
): Promise<void> {
  if (!row) throw new Error("admin invite mail: sent without a token");
  await transaction(scope, (tx) =>
    audit(tx, {
      actor: scope,
      action: "admin.invite_sent",
      entity: "admin_invite",
      entityId: row.id,
      meta: { kind: row.kind, sendCount: row.sendCount },
    }),
  );
}

/** The inviter's first name for the invite mail ("Sam invited you…"); "An admin owner" without one. */
async function userName(userId: string): Promise<string> {
  const first = await readUserFirstName(READ, userId);
  return first ?? "An admin owner";
}

export type AdminTeamNotice =
  | { userId: string; notice: "role-changed"; role: AdminTeamRole }
  | {
      userId: string;
      notice: "removed";
    };

/** Job `email:admin-team-notice`: tells the admin a role change or removal is about (MEDIUM 9). */
export async function sendAdminTeamNotice(payload: AdminTeamNotice): Promise<"sent" | "skipped"> {
  const email = await userEmailById(READ, payload.userId);
  if (!email) {
    log().info({ userId: payload.userId }, "admin team notice skipped: account gone");
    return "skipped";
  }
  if (payload.notice === "role-changed") {
    await sendTemplateFromJob("admin-role-changed", email, { role: payload.role });
  } else {
    await sendTemplateFromJob("admin-removed", email, {});
  }
  return "sent";
}

/** Jobs `email:admin-owner-notice` and `email:password-changed-owner-notice`: one owner, as queued with the change. */
export async function sendAdminOwnerNotice(payload: {
  event: AdminOwnerAlert;
  ownerId: string;
}): Promise<"sent" | "skipped"> {
  const email = await readOwnerAlertEmail(READ, payload.ownerId);
  if (!email) {
    log().info({ userId: payload.ownerId }, "admin owner notice skipped: account gone");
    return "skipped";
  }
  await sendTemplateFromJob("admin-owner-alert", email, { event: payload.event });
  return "sent";
}

/**
 * Alerts the release before queued, one job for all the owners (`email:admin-owner-alert`, `admin-owner-changed`,
 * `staff-second-factor-owner-alert`, `password-changed-owner-alert`): every other active owner is told
 * (MEDIUM 9), never the one who did it or the target, who has a notice of their own. One mail per owner. Every address
 * is tried before a provider error fails the job, so one that always fails can't keep the alert from the others; the
 * retry may repeat a notice (harmless, never lost). Over the day's budget the job is parked at once, as it holds for all.
 */
export async function sendAdminOwnerAlert(payload: {
  event: AdminOwnerAlert;
  exceptUserId: string;
  targetUserId?: string;
}): Promise<number> {
  const except = [payload.exceptUserId, payload.targetUserId].filter((id) => id !== undefined);
  const owners = await readOtherOwnerEmails(READ, except);
  if (owners.length === 0) {
    log().warn({ event: payload.event }, "admin owner alert: no other active owner to tell");
    return 0;
  }
  const failures: unknown[] = [];
  for (const email of owners) {
    try {
      await sendTemplateFromJob("admin-owner-alert", email, { event: payload.event });
    } catch (err) {
      if (err instanceof JobDeferral) throw err;
      failures.push(err);
    }
  }
  if (failures.length > 0) {
    log().warn(
      { event: payload.event, failed: failures.length, owners: owners.length },
      "admin owner alert: some owners were not mailed; the job is retried",
    );
    throw failures[0];
  }
  return owners.length;
}
