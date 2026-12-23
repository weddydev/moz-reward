import "server-only";
import {
  PASSWORD_RESET_MINUTES,
  type PasswordResetMailReason,
  type PasswordResetRole,
  passwordResetUrl,
} from "@/lib/password-reset";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { deliverAlertEmail } from "@/server/ops/alerts";
import { transaction } from "@/server/repos/_base";
import {
  isAdminsPasswordLink,
  markPasswordResetMailed,
  type PasswordResetTokenStatus,
  setPasswordResetToken,
} from "@/server/repos/password-reset";
import { readStaffResetNotice } from "@/server/repos/staff-second-factor";
import { userEmailById } from "@/server/repos/users";
import { newInviteToken } from "@/server/security/invite-token";
import { recordAudit } from "@/server/services/audit";

/*
 * The mails of a password link (P5-14, docs/plans/fu-A-pwreset.md rules 6 and 9), all critical: never dropped or delayed
 * by the day's budget. Kept apart from auth/password-reset.ts: the worker must not load the identity layer. Payloads
 * hold ids only; addresses are read when a mail goes, and the link's token is made here and stored as a hash.
 */
const SCOPE = systemScope(
  "job email:password-reset: make and mail one password link, and its notices",
);

/** Nothing to say to anyone: it was used, replaced or already mailed (a retry after the job had finished). */
const OVER: readonly PasswordResetTokenStatus[] = ["closed", "mailed"];

/**
 * Job `email:password-reset-link`. The new token goes on the row (and on record) in a transaction of its own before the
 * mail; "sent" and the end of the older links wait for a provider to take it. If that fails, the retry makes another
 * token and the last mailed link still works.
 */
export async function sendPasswordResetLink(
  payload: { resetId: string; userId: string },
  /** E2E only: the test server has no worker pool, so its hook brings `moz_worker` transactions of its own. */
  inTransaction: typeof transaction = transaction,
): Promise<"sent" | "skipped"> {
  const { resetId, userId } = payload;
  const row = { actorId: null, actorRole: "system", entity: "user", entityId: userId } as const;
  const email = await inTransaction(SCOPE, (tx) => userEmailById(SCOPE, userId, tx));
  if (!email) {
    log().warn({ resetId }, "password link skipped: account gone");
    return "skipped";
  }
  const { token, hash } = newInviteToken();
  const status = await inTransaction(SCOPE, async (tx) => {
    const s = await setPasswordResetToken(SCOPE, { resetId, tokenHash: hash }, tx);
    if (s === "set") {
      await recordAudit(tx, {
        ...row,
        action: "auth.password_reset_link_made",
        meta: { resetId },
      });
    } else if (!OVER.includes(s)) {
      await recordAudit(tx, {
        ...row,
        action: "auth.password_reset_refused",
        meta: { reason: s, resetId },
      });
    }
    return s;
  });
  if (status !== "set") {
    log().info({ resetId, status }, "password link skipped");
    return "skipped";
  }
  await sendTemplateFromJob("password-reset-link", email, {
    url: passwordResetUrl(env().APP_URL, token),
    minutes: PASSWORD_RESET_MINUTES,
  });
  await inTransaction(SCOPE, async (tx) => {
    // False: used or ended while the provider answered. It was sent all the same.
    await markPasswordResetMailed(SCOPE, resetId, tx);
    await recordAudit(tx, { ...row, action: "auth.password_reset_link_sent", meta: { resetId } });
  });
  return "sent";
}

/**
 * Job `email:password-reset-admin-link`: the link an admin owner sent someone. The payload comes from a request, so it
 * counts only if the audit log says this admin sent this link to this person (C-30). Whether the admin still may, and the
 * person still can have one, `password_reset_token` checks as for every link.
 */
export async function sendAdminPasswordLink(
  scope: TenantScope,
  payload: { resetId: string; userId: string },
  inTransaction: typeof transaction = transaction,
): Promise<"sent" | "skipped"> {
  const { resetId, userId } = payload;
  const theirs =
    scope.kind === "admin" &&
    (await inTransaction(SCOPE, (tx) =>
      isAdminsPasswordLink(SCOPE, { resetId, userId, adminId: scope.userId }, tx),
    ));
  if (!theirs) {
    log().warn({ resetId }, "password link skipped: not one this admin sent");
    return "skipped";
  }
  return sendPasswordResetLink(payload, inTransaction);
}

/** Job `email:password-reset-refused`: why there is no link. */
export async function sendPasswordResetRefused(payload: {
  userId: string;
  reason: PasswordResetMailReason;
}): Promise<"sent" | "skipped"> {
  const email = await userEmailById(SCOPE, payload.userId);
  if (!email) return "skipped";
  await sendTemplateFromJob("password-reset-refused", email, { reason: payload.reason });
  return "sent";
}

/** Job `email:password-changed`: to the person, every time. */
export async function sendPasswordChanged(userId: string): Promise<"sent" | "skipped"> {
  const email = await userEmailById(SCOPE, userId);
  if (!email) return "skipped";
  await sendTemplateFromJob("password-changed", email, {});
  return "sent";
}

/** Job `email:password-changed-notice`: one other owner of a shop the person works at, naming that shop only. */
export async function sendPasswordChangedNotice(payload: {
  ownerId: string;
  shopId: string;
  userId: string;
}): Promise<"sent" | "skipped"> {
  const facts = await readStaffResetNotice(SCOPE, payload);
  if (!facts) {
    log().info({ shopId: payload.shopId }, "password notice skipped: no longer an owner");
    return "skipped";
  }
  await sendTemplateFromJob("password-changed-notice", facts.email, {
    shopName: facts.shopName,
    firstName: facts.memberName?.trim().split(/\s+/)[0] || "Someone on your team",
  });
  return "sent";
}

/** Job `email:password-changed-alert`: both developers, for every owner's or admin's. Its own row: never folded. */
export async function sendPasswordChangedAlert(p: {
  userId: string;
  resetId: string;
  role: Exclude<PasswordResetRole, "staff">;
  channel: "self" | "admin";
  at: string;
}): Promise<void> {
  const { at, ...detail } = p;
  await deliverAlertEmail({
    kind: "auth.password_reset",
    category: "security",
    suppressed: 0,
    summary: false,
    at: new Date(at),
    detail,
  });
}
