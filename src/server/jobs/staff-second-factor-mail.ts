import "server-only";
import { inviteUrl } from "@/lib/staff-invite";
import type { StaffResetCheck } from "@/lib/staff-second-factor";
import { type AdminScope, systemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { deliverAlertEmail } from "@/server/ops/alerts";
import { transaction } from "@/server/repos/_base";
import {
  readReenrolForMail,
  readStaffResetNotice,
  rotateReenrolToken,
} from "@/server/repos/staff-second-factor";
import { newInviteToken } from "@/server/security/invite-token";
import { audit } from "@/server/services/audit";

/*
 * The mails of a shop member's two-step reset (P5-14, docs/plans/fu-A-mfareset.md rule 6), all critical: never dropped
 * or delayed by the day's budget. Kept apart from services/staff-second-factor.ts: the worker must not load the identity
 * layer that one reaches (as admin-team-mail.ts). Payloads hold ids only; addresses are read when a mail goes.
 */

const READ = systemScope(
  "job email:staff-second-factor: read the recipient's address at send time",
);

/**
 * Job `email:staff-second-factor-link`: the person's 24 h link, with a token made now, as the admin owner who reset
 * them. If that admin has lost the role, or the link was used, closed or is past its day, nothing is sent; the shop's
 * admin page then says the link wasn't sent.
 */
// admin-scope: the one re-enrolment link this job was queued for, mailed (audited) as the admin owner who made it
export async function sendStaffSecondFactorLink(
  scope: TenantScope,
  inviteId: string,
): Promise<"sent" | "skipped"> {
  if (scope.kind !== "admin" || scope.role !== "owner") {
    log().warn({ inviteId }, "two-step link mail skipped: not queued by an admin owner");
    return "skipped";
  }
  const link = await readReenrolForMail(scope, inviteId);
  if (!link) {
    log().warn({ inviteId }, "two-step link mail skipped: nothing to mail, or not this admin's");
    return "skipped";
  }
  let rotated: Awaited<ReturnType<typeof rotateReenrolToken>> = null;
  await sendTemplateFromJob("staff-second-factor-reset", link.email, async () => {
    const { token, hash } = newInviteToken();
    rotated = await transaction(scope, async (tx) => {
      const row = await rotateReenrolToken(scope, inviteId, hash, tx);
      // On record even if no answer comes back from the provider: the mail may have arrived, with a live link.
      if (row)
        await audit(tx, {
          actor: scope,
          action: "staff.second_factor_link_made",
          entity: "staff_invite",
          entityId: row.id,
          meta: { shopId: row.shopId, sendCount: row.sendCount },
        });
      return row;
    });
    if (!rotated) throw new AppError("NOT_FOUND"); // closed in between: the retry finds nothing to mail and stops
    return { url: inviteUrl(env().APP_URL, token), shopName: link.shopName };
  });
  await recordSent(scope, rotated);
  return "sent";
}

/**
 * Written only once a provider took the mail: the shop page reads it as "the link works until…". If it can't be written
 * the job runs again and mails a new link, so the page never says less than was sent for long, and never more.
 */
// admin-scope: the audit row of one re-enrolment link's mail, as the admin owner who made it
async function recordSent(
  scope: AdminScope,
  row: { id: string; shopId: string; sendCount: number } | null,
): Promise<void> {
  if (!row) throw new Error("two-step link mail: sent without a token");
  await transaction(scope, (tx) =>
    audit(tx, {
      actor: scope,
      action: "staff.second_factor_link_sent",
      entity: "staff_invite",
      entityId: row.id,
      meta: { shopId: row.shopId, sendCount: row.sendCount },
    }),
  );
}

/** Job `email:staff-second-factor-notice`: one other owner of a shop the person works at. No link. */
export async function sendStaffSecondFactorNotice(payload: {
  ownerId: string;
  shopId: string;
  userId: string;
}): Promise<"sent" | "skipped"> {
  const facts = await readStaffResetNotice(READ, payload);
  if (!facts) {
    log().info({ shopId: payload.shopId }, "two-step reset notice skipped: no longer an owner");
    return "skipped";
  }
  await sendTemplateFromJob("staff-second-factor-notice", facts.email, {
    shopName: facts.shopName,
    firstName: facts.memberName?.trim().split(/\s+/)[0] || "Someone on your team",
  });
  return "sent";
}

/**
 * Job `email:staff-second-factor-alert`: both developers, for every reset. Its own outbox row, so it is neither folded
 * with others nor held back by the day's alert ceiling, and it goes whatever has become of the admin since.
 */
export async function sendStaffSecondFactorAlert(
  scope: TenantScope,
  p: {
    shopId: string;
    userId: string;
    inviteId: string;
    numberLost: boolean;
    checkedBy: StaffResetCheck;
    at: string;
  },
): Promise<void> {
  const { at, userId, ...detail } = p;
  await deliverAlertEmail({
    kind: "auth.staff_second_factor_reset",
    category: "security",
    suppressed: 0,
    summary: false,
    at: new Date(at),
    detail: { adminId: scope.userId, memberId: userId, ...detail },
  });
}
