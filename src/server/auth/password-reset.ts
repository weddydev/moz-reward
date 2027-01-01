import "server-only";
import { after } from "next/server";
import { newId } from "@/lib/id";
import {
  PASSWORD_RESET_MAIL_REASONS,
  PASSWORD_RESET_MESSAGES,
  PASSWORD_RESET_TURNSTILE_ACTION,
  type PasswordResetMailReason,
} from "@/lib/password-reset";
import { isInviteTokenShaped } from "@/lib/staff-invite";
import { authScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { checkBreachedPassword } from "@/server/integrations/breach";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  completePasswordResetRow,
  openPasswordReset,
  type PasswordResetCompletion,
  type PasswordResetPerson,
  passwordResetLive,
  passwordResetPerson,
} from "@/server/repos/password-reset";
import { otherOwnersToTell } from "@/server/repos/staff-second-factor";
import { securityAlert } from "@/server/security/alert";
import { emailKey } from "@/server/security/email-key";
import { inviteTokenHash } from "@/server/security/invite-token";
import { ipBucket } from "@/server/security/ip-bucket";
import { ipLimit, limit, limitOrThrow } from "@/server/security/rate-limit";
import { isTurnstileOutage, verifyTurnstile } from "@/server/security/turnstile";
import { queuePasswordOwnerAlerts } from "@/server/services/admin-owner-alerts";
import { hashIp, recordAudit } from "@/server/services/audit";
import { adminIpDenied, offList } from "./admin-ip";
import { hashPassword } from "./password";
import { privilegedUserByEmail } from "./privileged";
import { assertPasswordLength, INVITE_MESSAGES } from "./staff-invite";
import { clearStaffLoginFailures } from "./staff-login";

/**
 * A forgotten password of a shop owner, staff member or admin (P5-14; docs/plans/fu-A-pwreset.md rules 5 to 10). In the
 * identity layer: it runs before there is a session, as `moz_auth`, and the 0159 definers hold the rules.
 *
 * Asking: the security check, the limits (all closed when Redis or Cloudflare is down), then one answer for every
 * address. Who it is, the row and the mail come after the response. The mail job makes the token
 * (jobs/password-reset-mail.ts), so none is ever here, in the outbox or in a log.
 *
 * Using a link: is it live, then the password's length and the breach list, then Argon2, then one transaction for the
 * new hash, the end of every session, trusted device and half-finished sign-in, the audit row and the mails. It signs
 * nobody in and touches no second factor.
 */
export { PASSWORD_RESET_MESSAGES } from "@/lib/password-reset";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
export const PASSWORD_RESET_LIMITS = {
  ipHour: { max: 10, windowSec: HOUR },
  ipDay: { max: 20, windowSec: DAY },
  /** One address from one network. */
  source: { max: 3, windowSec: HOUR },
  /** One address, known or not, from anywhere. The database counts a real person's links again. */
  address: { max: 10, windowSec: DAY },
  /** "We can't send you a link" mails: one per person, and in all. */
  refusedPerson: { max: 1, windowSec: DAY },
  refusedAll: { max: 20, windowSec: DAY },
  use: { max: 10, windowSec: 10 * 60 },
} as const;
/**
 * Self-service links in 24 h at which the developers are told. Not at each one after: a flood would use up the day's
 * alert emails. `password_reset_open` counts under a lock, so no number is skipped, and stops them at the
 * last, which has a kind of its own: alerts of one kind are folded together and capped, so it could be lost in the rest.
 */
const VOLUME_ALERT_AT: readonly number[] = [40, 60, 80];
const VOLUME_STOP = 100;

const SCOPE = authScope("password reset by emailed link: before any session exists (P5-14)");

// ── Asking ─────────────────────────────────────────────────────────────────────────────────────────────────────
export async function requestPasswordReset(input: {
  email: string;
  ip: string;
  turnstileToken: string | null;
}): Promise<{ requested: true }> {
  const { email, ip } = input;
  const human = await verifyTurnstile(input.turnstileToken, ip, {
    action: PASSWORD_RESET_TURNSTILE_ACTION,
  });
  if (!human.ok) {
    if (human.reason === "not-configured" || isTurnstileOutage(human.reason)) {
      log().warn({ reason: human.reason }, "password link refused: security check unavailable");
      throw new AppError("UNAVAILABLE", PASSWORD_RESET_MESSAGES.unavailable);
    }
    throw new AppError("VALIDATION", PASSWORD_RESET_MESSAGES.securityCheck);
  }
  const address = emailKey(email);
  const checks = [
    ipLimit("password-reset-hour", ip, PASSWORD_RESET_LIMITS.ipHour),
    ipLimit("password-reset-day", ip, PASSWORD_RESET_LIMITS.ipDay),
    {
      key: `password-reset-source:${address}:${hashIp(ipBucket(ip))}`,
      ...PASSWORD_RESET_LIMITS.source,
    },
    { key: `password-reset-address:${address}`, ...PASSWORD_RESET_LIMITS.address },
  ];
  for (const check of checks) {
    if (check) await limitOrThrow({ ...check, onError: "closed" });
  }
  const work = () => openLink(email, ip);
  try {
    after(work);
  } catch {
    void work(); // outside a Next request (scripts)
  }
  return { requested: true };
}

/** After the response: whose address it is, and a link or a reason. Never throws; an unknown address or a customer leaves nothing. */
async function openLink(email: string, ip: string): Promise<void> {
  try {
    const user = await privilegedUserByEmail(email);
    if (!user) return;
    const resetId = newId();
    const opened = await transaction(SCOPE, async (tx) => {
      const r = await openPasswordReset(SCOPE, { userId: user.id, resetId }, tx);
      if (r.status === "opened") {
        await writeOutbox(SCOPE, tx, "email", "password-reset-link", { resetId, userId: user.id });
        await recordAudit(tx, {
          actorId: null,
          actorRole: "system",
          action: "auth.password_reset_requested",
          entity: "user",
          entityId: user.id,
          meta: { resetId },
          ip,
        });
      } else if (r.status !== "customer") {
        await auditRefusal(tx, user.id, { reason: r.status }, ip);
      }
      return r;
    });
    if (opened.status === "opened") {
      const last24h = opened.recent;
      if (last24h === VOLUME_STOP) securityAlert("auth.password_reset_stopped", { last24h });
      else if (VOLUME_ALERT_AT.includes(last24h)) {
        securityAlert("auth.password_reset_volume", { last24h });
      }
    }
    const told = PASSWORD_RESET_MAIL_REASONS.find((reason) => reason === opened.status);
    if (told) await tellWhyNot(user.id, told);
  } catch (err) {
    log().error({ err }, "password link not opened");
  }
}

/** The person hears why there is no link: once a day, within a daily total, and not at all while Redis is down. */
async function tellWhyNot(userId: string, reason: PasswordResetMailReason): Promise<void> {
  const caps = [
    { key: `password-reset-refused:${userId}`, ...PASSWORD_RESET_LIMITS.refusedPerson },
    { key: "password-reset-refused:all", ...PASSWORD_RESET_LIMITS.refusedAll },
  ];
  for (const cap of caps) {
    if (!(await limit({ ...cap, onError: "closed" })).ok) return;
  }
  await transaction(SCOPE, (tx) =>
    writeOutbox(SCOPE, tx, "email", "password-reset-refused", { userId, reason }),
  );
}

const auditRefusal = (
  tx: Transaction,
  userId: string,
  meta: { reason: string; resetId?: string },
  ip: string,
): Promise<void> =>
  recordAudit(tx, {
    actorId: null,
    actorRole: "system",
    action: "auth.password_reset_refused",
    entity: "user",
    entityId: userId,
    meta,
    ip,
  });

// ── Using a link ───────────────────────────────────────────────────────────────────────────────────────────────
export async function completePasswordReset(input: {
  token: string;
  password: string;
  ip: string;
  /** The request's, for the admin IP allowlist (an admin's link works only inside it). */
  headers: Headers | null;
}): Promise<{ changed: true }> {
  const { token, password, ip } = input;
  const dead = () => new AppError("NOT_FOUND", PASSWORD_RESET_MESSAGES.dead);
  const perIp = ipLimit("password-reset-use", ip, PASSWORD_RESET_LIMITS.use);
  if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
  if (!isInviteTokenShaped(token)) throw dead();
  const tokenHash = inviteTokenHash(token);
  const link = await passwordResetLive(SCOPE, tokenHash);
  if (link.dead) {
    const { userId, ...why } = link.dead;
    await transaction(SCOPE, (tx) => auditRefusal(tx, userId, why, ip));
  }
  if (!link.live) throw dead();
  assertPasswordLength(password);
  if ((await checkBreachedPassword(password)).breached) {
    throw new AppError("VALIDATION", INVITE_MESSAGES.breached, {
      password: [INVITE_MESSAGES.breached],
    });
  }
  const passwordHash = await hashPassword(password);
  const off = offList(input.headers);

  const { done, person } = await transaction(SCOPE, async (tx) => {
    const r = await completePasswordResetRow(
      SCOPE,
      { tokenHash, passwordHash, adminNetwork: off === null },
      tx,
    );
    if (r.status !== "completed") {
      if (r.userId) await auditRefusal(tx, r.userId, { reason: r.reason, resetId: r.resetId }, ip);
      return { done: r, person: null };
    }
    const who = await passwordResetPerson(SCOPE, r.userId, tx);
    await recordAudit(tx, {
      actorId: null,
      actorRole: "system",
      action: "auth.password_reset_completed",
      entity: "user",
      entityId: r.userId,
      meta: { resetId: r.resetId, channel: r.channel, role: who.role },
      ip,
    });
    await queueNotices(tx, r, who);
    return { done: r, person: who };
  });
  if (!person) {
    if (done.reason === "network" && off) adminIpDenied(done.userId, off.ip, "reset");
    throw dead();
  }
  await clearStaffLoginFailures(person.email, ip);
  return { changed: true };
}

/**
 * Rule 9: the person; the other active owners of their shops (a stolen phone has the mailbox and the authenticator
 * together, so someone else must hear of it); for an admin the other admin owners; for an owner or admin the developers.
 */
async function queueNotices(
  tx: Transaction,
  done: Extract<PasswordResetCompletion, { status: "completed" }>,
  { role }: PasswordResetPerson,
): Promise<void> {
  const { userId, resetId, channel } = done;
  await writeOutbox(SCOPE, tx, "email", "password-changed", { userId });
  for (const { ownerId, shopId } of await otherOwnersToTell(SCOPE, { userId }, tx)) {
    await writeOutbox(SCOPE, tx, "email", "password-changed-notice", { ownerId, shopId, userId });
  }
  if (role === "admin") {
    await queuePasswordOwnerAlerts(SCOPE, tx, userId);
  }
  if (role !== "staff") {
    await writeOutbox(SCOPE, tx, "email", "password-changed-alert", {
      userId,
      resetId,
      role,
      channel,
      at: new Date().toISOString(),
    });
  }
}
