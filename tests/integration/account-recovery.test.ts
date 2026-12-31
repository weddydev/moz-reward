import { createHash, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { POST as cancelLink } from "@/app/api/account/recovery/cancel/route";
import { POST as confirmLink } from "@/app/api/account/recovery/confirm/route";
import { cancelMyRecoveryAction } from "@/features/me/actions";
import { maskEmail } from "@/lib/customer-admin";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accountRecoveries,
  accounts,
  auditLogs,
  dataRequests,
  ledgerEntries,
  notifications,
  outbox,
  sessions,
  twoFactors,
  users,
  verifications,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import {
  runAccountRecoveries,
  sendEmailChangedMail,
  sendRecoveryApprovedNotices,
  sendRecoveryConfirmMail,
  sendRecoveryNoticeMail,
} from "@/server/jobs/account-recovery-job";
import { liveRecoveries } from "@/server/jobs/rehash";
import { transaction, withScope } from "@/server/repos/_base";
import { completeRecovery, listUserRecoveries } from "@/server/repos/account-recoveries";
import { emailKey } from "@/server/security/email-key";
import { setLookupMasterKeyForTests } from "@/server/security/keys";
import {
  approveAccountRecovery,
  cancelAccountRecovery,
  cancelOwnAccountRecovery,
  openAccountRecovery,
  RECOVERY_MESSAGES,
  RECOVERY_OPEN_LIMIT,
} from "@/server/services/account-recovery";
import { blockCustomer } from "@/server/services/admin-customers";
import { openCustomerDataRequest } from "@/server/services/data-requests";
import { readMeNotices } from "@/server/services/me-notices";
import {
  fakeEmail,
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";
import { chunkedBody } from "../support/chunked-body";
import { latestEmailTo } from "../support/mailpit";

/**
 * P2-13 step D (PRODUCT §16, §19 "lost access"; plan docs/phases/P2-13-plan.md §4, §9; drizzle/0073): the customer
 * proves member ID + phone + last shop; one admin opens, the new address confirms, a second admin (7+ days on the
 * team, not invited by the first in 30 days) approves after a step-up bound to the request; a 72 h hold with a
 * cancel link to the old address; the worker completes it and notifies both addresses. Every step is audited.
 */
const IP = "203.0.113.9";
const PHONE = "+447400123456";
const DAY = 86_400_000;
const DENIED = "42501";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

/** An admin on the team for 30 days (the approval rules need 7+). */
async function admin(
  role: AdminScope["role"] = "support",
  over: { createdAt?: Date; invitedBy?: string } = {},
): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role, { createdAt: new Date(Date.now() - 30 * DAY), ...over });
  return mintAdminScope({ userId: user.id, role });
}

async function earn(membershipId: string, shopId: string, at: Date): Promise<void> {
  await db()
    .insert(ledgerEntries)
    .values({
      membershipId,
      shopId,
      type: "earn",
      points: 10,
      idempotencyKey: `${newId()}:earn`,
      createdAt: at,
    });
}

/** A customer with a phone and two shops: the last visit (earn) was at `lastShop`. */
async function member() {
  const user = await makeUser({ password: null });
  const profile = await makeCustomerProfile(user.id);
  await setCustomerPhone(user.id, PHONE);
  const [older, last] = [await makeShop(), await makeShop()];
  const m1 = await makeMembership(user.id, older.id);
  const m2 = await makeMembership(user.id, last.id);
  await earn(m2.id, last.id, new Date(Date.now() - 2 * DAY));
  await earn(m1.id, older.id, new Date(Date.now() - 10 * DAY));
  return {
    userId: user.id,
    email: user.email,
    memberId: profile.memberId,
    lastShop: last.id,
    olderShop: older.id,
  };
}

type Member = Awaited<ReturnType<typeof member>>;

const proofs = (m: Member, over: Partial<Parameters<typeof openAccountRecovery>[1]> = {}) => ({
  memberId: m.memberId,
  phone: "07400 123456",
  shopId: m.lastShop,
  newEmail: fakeEmail("moved"),
  ip: IP,
  ...over,
});

const row = async (id: string) =>
  (await db().select().from(accountRecoveries).where(eq(accountRecoveries.id, id)))[0];

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

const origin = (): string => new URL(env().APP_URL).origin;
const postLink = (
  route: (r: Request) => Promise<Response>,
  path: string,
  id: string,
  token: string,
) =>
  route(
    new Request(`${origin()}${path}`, {
      method: "POST",
      headers: { origin: origin(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ recoveryId: id, token }).toString(),
    }),
  );
const result = (res: Response): string | null =>
  new URL(res.headers.get("location") ?? "http://x/").searchParams.get("result");

/** The token a mail carried in its link's fragment (`#<id>.<token>`). */
async function linkTokenIn(to: string, subject: string): Promise<{ id: string; token: string }> {
  const mail = await latestEmailTo(to, { subject });
  const url = new URL(mail.text.match(/https?:\/\/\S+/)?.[0] ?? "");
  expect(url.origin).toBe(origin());
  expect(url.search).toBe("");
  const [id, token] = url.hash.slice(1).split(".");
  return { id: id ?? "", token: token ?? "" };
}

/** Opens a request and confirms its new address (through the mailed link). */
async function openConfirmed(m: Member, opener: AdminScope, newEmail = fakeEmail("moved")) {
  const { recoveryId } = await openAccountRecovery(opener, proofs(m, { newEmail }));
  expect(await sendRecoveryConfirmMail(opener, recoveryId)).toEqual({ sent: true });
  const link = await linkTokenIn(newEmail, "Confirm your new");
  expect(
    result(await postLink(confirmLink, "/api/account/recovery/confirm", link.id, link.token)),
  ).toBe("confirmed");
  return { recoveryId, newEmail };
}

async function approve(approver: AdminScope, recoveryId: string) {
  const sessionId = `sess-${newId()}`;
  await storeStepUpGrant({
    sessionId,
    userId: approver.userId,
    recoveryId,
    purpose: "customer-recovery",
  });
  return approveAccountRecovery(approver, { recoveryId, sessionId, ip: IP });
}

/**
 * The completion definer goes by the database's clock, and Docker's on a Mac can be seconds behind ours (KI-285): a
 * notice "sent 72 h ago" to the millisecond was still too new for it, and nothing was completed.
 */
const CLOCK_MARGIN_MS = 60_000;

/**
 * Moves the hold into the past (fixed once approved, so as the owner without the guards, in one transaction). The
 * old-address notice counts as sent more than 72 h ago unless `noticeSent` is false (then it never went).
 */
async function endHold(recoveryId: string, { noticeSent = true } = {}): Promise<void> {
  await db().transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE account_recoveries DISABLE TRIGGER USER`);
    await tx
      .update(accountRecoveries)
      .set({
        holdUntil: new Date(Date.now() - CLOCK_MARGIN_MS),
        approvedAt: new Date(Date.now() - 3 * DAY - CLOCK_MARGIN_MS),
        noticeSentAt: noticeSent ? new Date(Date.now() - 3 * DAY - CLOCK_MARGIN_MS) : null,
      })
      .where(eq(accountRecoveries.id, recoveryId));
    await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER USER`);
  });
}

const auditsFor = async (recoveryId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(
      sql`${auditLogs.meta}::text LIKE ${`%${recoveryId}%`} OR ${auditLogs.entityId} = ${recoveryId}`,
    );

const JOB = systemScope("test: account recoveries run");

describe("[P2-13] account recovery: two admins, the new address confirmed, a 72 h hold", () => {
  it("moves the login email after the hold: sessions, Google links and the old address's sign-in links go; both addresses told", async () => {
    const m = await member();
    const opener = await admin("support");
    const approver = await admin("owner");
    const { recoveryId, newEmail } = await openConfirmed(m, opener);

    // [L6] The definer can't compute the key in SQL, so it trusts the service: both come from the new address.
    expect(await row(recoveryId)).toMatchObject({
      newEmailKey: emailKey(newEmail),
      newEmailMasked: maskEmail(newEmail),
    });

    // The confirm token is single use, and the row keeps only its hash.
    expect(await row(recoveryId)).toMatchObject({ status: "open", confirmTokenHash: null });
    expect((await row(recoveryId))?.newEmailConfirmedAt).toBeInstanceOf(Date);

    const { holdUntil } = await approve(approver, recoveryId);
    expect(Math.abs(holdUntil.getTime() - (Date.now() + 72 * 3_600_000))).toBeLessThan(60_000);
    expect(await row(recoveryId)).toMatchObject({
      status: "approved",
      approvedBy: approver.userId,
    });
    const jobs = (
      await db()
        .select()
        .from(outbox)
        .where(sql`${outbox.payload}::text LIKE ${`%${recoveryId}%`}`)
    ).map((o) => `${o.queue}:${o.jobName}`);
    expect(jobs).toEqual(
      expect.arrayContaining([
        "email:account-recovery-confirm",
        "email:account-recovery-notice",
        "notifications:account-recovery-approved",
      ]),
    );

    // The old address gets the notice with its cancel link; Me and the admin owners get their notices.
    expect((await row(recoveryId))?.noticeSentAt).toBeNull();
    expect(await sendRecoveryNoticeMail(approver, recoveryId)).toEqual({ sent: true });
    expect((await row(recoveryId))?.noticeSentAt).toBeInstanceOf(Date);
    const cancel = await linkTokenIn(m.email, "moving to a new email");
    expect(cancel.id).toBe(recoveryId);
    expect((await row(recoveryId))?.cancelTokenHash).toBe(sha256(cancel.token));
    await sendRecoveryApprovedNotices(approver, recoveryId);
    const notices = await db()
      .select()
      .from(notifications)
      .where(sql`${notifications.payload}::text LIKE ${`%${recoveryId}%`}`);
    expect(notices.find((n) => n.userId === m.userId)?.type).toBe("account_recovery_pending");
    expect(
      notices.filter((n) => n.type === "account_recovery_alert").length,
    ).toBeGreaterThanOrEqual(1);

    // Before the 72 hours nothing changes.
    await runAccountRecoveries(JOB);
    expect(await row(recoveryId)).toMatchObject({ status: "approved" });

    // What the completion removes: a session, a Google link, a pending magic link for the old address, every passkey
    // and second factor (a synced passkey on the lost device), and a ready export's emailed link (to the old address).
    await db()
      .insert(sessions)
      .values({
        id: newId(),
        userId: m.userId,
        token: newId(),
        expiresAt: new Date(Date.now() + DAY),
      });
    await db()
      .insert(accounts)
      .values({ userId: m.userId, providerId: "google", accountId: newId() });
    const magic = newId();
    await db()
      .insert(verifications)
      .values({
        id: magic,
        identifier: newId(),
        value: JSON.stringify({ email: m.email, attempt: 0 }),
        expiresAt: new Date(Date.now() + 900_000),
      });
    await db()
      .insert(twoFactors)
      .values({ id: newId(), userId: m.userId, secret: "s", backupCodes: "b", verified: true });
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, m.userId));
    await db().execute(sql`
      INSERT INTO passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
      VALUES (${newId()}::uuid, 'phone', 'pk', ${m.userId}::uuid, ${newId()}, 0, 'multiDevice', true)`);
    const exportId = newId();
    await db()
      .insert(dataRequests)
      .values({
        id: exportId,
        userId: m.userId,
        kind: "export",
        source: "self",
        requestedBy: m.userId,
        dueAt: new Date(Date.now() + 30 * DAY),
        status: "ready",
        finishedAt: new Date(),
        fileKey: `dsar/${exportId}.zip`,
        linkTokenHash: sha256("export-link"),
        linkExpiresAt: new Date(Date.now() + DAY),
      });

    await endHold(recoveryId);
    const run = await runAccountRecoveries(JOB);
    expect(run.completed).toBeGreaterThanOrEqual(1);

    const [u] = await db().select().from(users).where(eq(users.id, m.userId));
    expect(u).toMatchObject({ email: newEmail, emailVerified: false });
    expect(await db().select().from(sessions).where(eq(sessions.userId, m.userId))).toEqual([]);
    expect(
      await db()
        .select()
        .from(accounts)
        .where(and(eq(accounts.userId, m.userId), eq(accounts.providerId, "google"))),
    ).toEqual([]);
    expect(await db().select().from(verifications).where(eq(verifications.id, magic))).toEqual([]);
    expect(u?.twoFactorEnabled).toBe(false);
    expect(await db().select().from(twoFactors).where(eq(twoFactors.userId, m.userId))).toEqual([]);
    expect([
      ...(await db().execute(sql`SELECT 1 FROM passkeys WHERE user_id = ${m.userId}::uuid`)),
    ]).toEqual([]);
    const [dsar] = await db().select().from(dataRequests).where(eq(dataRequests.id, exportId));
    // The link is gone; the signed-in download (the file) stays the customer's.
    expect(dsar).toMatchObject({ linkTokenHash: null, linkExpiresAt: null, status: "ready" });
    expect(dsar?.fileKey).toBe(`dsar/${exportId}.zip`);

    // The finished row keeps the old address only until its notice went; never the new one.
    const done = await row(recoveryId);
    expect(done).toMatchObject({ status: "completed", newEmail: null, oldEmail: m.email });
    expect(await sendEmailChangedMail(recoveryId, "old")).toEqual({ sent: true });
    const oldMail = await latestEmailTo(m.email, { subject: "moved to a new email" });
    expect(oldMail.text).toContain(done?.newEmailMasked ?? "?");
    expect(oldMail.text).not.toContain(newEmail);
    expect(await sendEmailChangedMail(recoveryId, "new")).toEqual({ sent: true });
    await latestEmailTo(newEmail, { subject: "now uses this email" });
    const after = await row(recoveryId);
    expect(after?.oldEmail).toBeNull();
    expect(JSON.stringify(after)).not.toContain(newEmail);
    expect(JSON.stringify(after)).not.toContain(m.email);

    const actions = (await auditsFor(recoveryId)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "customer.recovery_open",
        "customer.recovery_email_confirmed",
        "customer.recovery_approve",
        "customer.recovery_complete",
      ]),
    );
    for (const a of await auditsFor(recoveryId)) {
      expect(JSON.stringify(a.meta)).not.toContain(newEmail);
      expect(JSON.stringify(a.meta)).not.toContain(m.email);
    }
  });

  it("a failed proof gets one generic answer and an audit row naming nobody; nothing is opened", async () => {
    const m = await member();
    const opener = await admin("support");
    const attempts = [
      proofs(m, { phone: "07400 123999" }), // wrong phone
      proofs(m, { shopId: m.olderShop }), // a shop they visited, but not last
      proofs(m, { memberId: "ZZZZZZ" }), // no such member
    ];
    for (const a of attempts) {
      const err = await appError(() => openAccountRecovery(opener, a));
      expect(err).toMatchObject({ code: "VALIDATION", message: RECOVERY_MESSAGES.mismatch });
    }
    expect(
      await db().select().from(accountRecoveries).where(eq(accountRecoveries.userId, m.userId)),
    ).toEqual([]);
    const refused = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorId, opener.userId),
          eq(auditLogs.action, "customer.recovery_refused"),
        ),
      );
    expect(refused).toHaveLength(3);
    for (const r of refused) {
      expect(r.entityId).toBeNull();
      expect(r.meta).toEqual({ reason: "proof" });
    }
  });

  it("can't complete with one admin, the same admin approving, an unconfirmed address, or a missing step-up", async () => {
    const m = await member();
    const opener = await admin("support");
    const approver = await admin("support");
    const { recoveryId } = await openAccountRecovery(opener, proofs(m));
    // Not confirmed yet.
    expect(await appError(() => approve(approver, recoveryId))).toMatchObject({
      code: "CONFLICT",
      message: RECOVERY_MESSAGES.unconfirmed,
    });
    await sendRecoveryConfirmMail(opener, recoveryId);
    const r = await row(recoveryId);
    const link = await linkTokenIn(r?.newEmail ?? "", "Confirm your new");
    await postLink(confirmLink, "/api/account/recovery/confirm", link.id, link.token);
    // The same link again: used up.
    expect(
      result(await postLink(confirmLink, "/api/account/recovery/confirm", link.id, link.token)),
    ).toBe("invalid");
    // The opener can't approve their own request.
    expect(await appError(() => approve(opener, recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.sameAdmin,
    });
    // A second admin without a step-up, or with one for another request, is refused and nothing changes.
    expect(
      await appError(() =>
        approveAccountRecovery(approver, { recoveryId, sessionId: "s-none", ip: IP }),
      ),
    ).toMatchObject({ code: "MFA_REQUIRED" });
    await storeStepUpGrant({
      sessionId: "s-other",
      userId: approver.userId,
      recoveryId: newId(),
      purpose: "customer-recovery",
    });
    expect(
      await appError(() =>
        approveAccountRecovery(approver, { recoveryId, sessionId: "s-other", ip: IP }),
      ),
    ).toMatchObject({ code: "MFA_REQUIRED" });
    expect(await row(recoveryId)).toMatchObject({ status: "open", approvedBy: null });

    // Only the completion job runs a request, and only past the hold: the guard refuses everything else.
    await approve(approver, recoveryId);
    expect(
      await pgCode(() =>
        db()
          .update(accountRecoveries)
          .set({ status: "completed", completedAt: new Date(), newEmail: null })
          .where(eq(accountRecoveries.id, recoveryId)),
      ),
    ).toBe(DENIED);
    await runAccountRecoveries(JOB);
    expect(await row(recoveryId)).toMatchObject({ status: "approved" });
    const [u] = await db().select().from(users).where(eq(users.id, m.userId));
    expect(u?.email).toBe(m.email);
  });

  it("an admin on the team under 7 days, or invited by the other in the last 30, can't approve", async () => {
    const m = await member();
    const opener = await admin("support");
    const { recoveryId } = await openConfirmed(m, opener);
    const fresh = await admin("owner", { createdAt: new Date() });
    expect(await appError(() => approve(fresh, recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.adminTooNew,
    });
    const invitee = await admin("owner", {
      createdAt: new Date(Date.now() - 20 * DAY),
      invitedBy: opener.userId,
    });
    expect(await appError(() => approve(invitee, recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.invited,
    });
    // The opener is the new one: the same rule.
    const m2 = await member();
    const newOpener = await admin("support", { createdAt: new Date() });
    const second = await openConfirmed(m2, newOpener);
    const veteran = await admin("owner");
    expect(await appError(() => approve(veteran, second.recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.adminTooNew,
    });
    const refused = (await auditsFor(recoveryId)).filter(
      (a) => a.action === "customer.recovery_approve_refused",
    );
    expect(refused.map((a) => (a.meta as { reason: string }).reason)).toEqual(
      expect.arrayContaining(["admin_too_new", "invited"]),
    );
  });

  it("refuses a shop team or admin account, a blocked one and one with a deletion request open", async () => {
    const opener = await admin("support");
    const staffer = await member();
    await makeStaff(staffer.lastShop, staffer.userId, "staff");
    expect(await appError(() => openAccountRecovery(opener, proofs(staffer)))).toMatchObject({
      code: "CONFLICT",
      message: RECOVERY_MESSAGES.privileged,
    });
    const adminMember = await member();
    await makeAdmin(adminMember.userId, "moderator");
    expect(await appError(() => openAccountRecovery(opener, proofs(adminMember)))).toMatchObject({
      message: RECOVERY_MESSAGES.privileged,
    });
    // P5-14: it names what exists (an admin owner's two-step reset), never a password reset, which doesn't.
    expect(RECOVERY_MESSAGES.privileged).toMatch(/admin owner can reset it: on the shop's page/);
    expect(RECOVERY_MESSAGES.privileged).not.toMatch(/password/i);
    const blocked = await member();
    await blockCustomer(opener, {
      userId: blocked.userId,
      reason: "Abuse reported by two shops.",
      ip: IP,
    });
    expect(await appError(() => openAccountRecovery(opener, proofs(blocked)))).toMatchObject({
      message: RECOVERY_MESSAGES.blocked,
    });
    const leaving = await member();
    await openCustomerDataRequest(opener, { userId: leaving.userId, kind: "deletion", ip: IP });
    expect(await appError(() => openAccountRecovery(opener, proofs(leaving)))).toMatchObject({
      message: RECOVERY_MESSAGES.erasurePending,
    });
  });

  it("a new address already taken is refused at open, at approval and at completion", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");
    const someone = await makeUser({ password: null });
    // At open: another account's address, the account's own, or another live request's.
    const a = await member();
    expect(
      await appError(() => openAccountRecovery(opener, proofs(a, { newEmail: someone.email }))),
    ).toMatchObject({ message: RECOVERY_MESSAGES.emailTaken });
    expect(
      await appError(() =>
        openAccountRecovery(opener, proofs(a, { newEmail: a.email.toUpperCase() })),
      ),
    ).toMatchObject({ message: RECOVERY_MESSAGES.sameEmail });
    const shared = fakeEmail("shared");
    const live = await openAccountRecovery(opener, proofs(a, { newEmail: shared }));
    const b = await member();
    expect(
      await appError(() =>
        openAccountRecovery(opener, proofs(b, { newEmail: shared.toUpperCase() })),
      ),
    ).toMatchObject({ message: RECOVERY_MESSAGES.emailTaken });
    expect(await appError(() => openAccountRecovery(opener, proofs(a)))).toMatchObject({
      message: RECOVERY_MESSAGES.alreadyOpen,
    });
    await cancelAccountRecovery(opener, { recoveryId: live.recoveryId, ip: IP });

    // At approval: someone signed up with it after it was confirmed.
    const c = await member();
    const atApprove = await openConfirmed(c, opener);
    await makeUser({ email: atApprove.newEmail, password: null });
    expect(await appError(() => approve(approver, atApprove.recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.emailTaken,
    });

    // At completion: taken during the hold → failed, audited, nothing about the account changes.
    const d = await member();
    const atComplete = await openConfirmed(d, opener);
    await approve(approver, atComplete.recoveryId);
    await makeUser({ email: atComplete.newEmail, password: null });
    await endHold(atComplete.recoveryId);
    const run = await runAccountRecoveries(JOB);
    expect(run.failed).toBeGreaterThanOrEqual(1);
    expect(await row(atComplete.recoveryId)).toMatchObject({
      status: "failed",
      failure: "email_taken",
      newEmail: null,
      oldEmail: null,
      cancelTokenHash: null,
    });
    const [u] = await db().select().from(users).where(eq(users.id, d.userId));
    expect(u?.email).toBe(d.email);
    expect((await auditsFor(atComplete.recoveryId)).map((x) => x.action)).toContain(
      "customer.recovery_failed",
    );
  });

  it("[P5-14] a lookup key rotation leaves live requests as they are; two for one address (old and new key) end with one email_taken", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");
    const shared = fakeEmail("shared");
    const [a, b] = [await member(), await member()];
    const before = await liveRecoveries();
    const first = await openConfirmed(a, opener, shared);
    await approve(approver, first.recoveryId);
    const waiting = await row(first.recoveryId);
    try {
      setLookupMasterKeyForTests(randomBytes(32).toString("base64"));
      // The phone proof of the second member, as `keys:rehash` leaves it.
      await setCustomerPhone(b.userId, PHONE);
      const second = await openConfirmed(b, opener, shared);
      expect(await liveRecoveries()).toEqual({
        open: before.open + 1,
        approved: before.approved + 1,
      });
      expect(await row(first.recoveryId)).toEqual(waiting);
      expect((await row(second.recoveryId))?.newEmailKey).not.toBe(waiting?.newEmailKey);
      await approve(approver, second.recoveryId);
      for (const r of [first, second]) await endHold(r.recoveryId);
      await runAccountRecoveries(JOB);

      const ended = [await row(first.recoveryId), await row(second.recoveryId)];
      expect(ended.map((r) => r?.status).sort()).toEqual(["completed", "failed"]);
      expect(ended.find((r) => r?.status === "failed")?.failure).toBe("email_taken");
      const moved = await db().select().from(users).where(eq(users.email, shared.toLowerCase()));
      expect(moved).toHaveLength(1);
    } finally {
      setLookupMasterKeyForTests(undefined);
    }
  });

  it("stops on each cancel path: an admin, the customer in Me, the old address's link; the row keeps no address", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");

    const byAdmin = await member();
    const r1 = await openConfirmed(byAdmin, opener);
    await cancelAccountRecovery(approver, { recoveryId: r1.recoveryId, ip: IP });
    expect(await row(r1.recoveryId)).toMatchObject({
      status: "cancelled",
      cancelSource: "admin",
      cancelledBy: approver.userId,
      newEmail: null,
    });
    expect(await appError(() => approve(approver, r1.recoveryId))).toMatchObject({
      message: RECOVERY_MESSAGES.notOpen,
    });

    const byCustomer = await member();
    const r2 = await openConfirmed(byCustomer, opener);
    await approve(approver, r2.recoveryId);
    // Another customer can't see or cancel it; the customer it is about can.
    const other = await member();
    expect(
      await appError(() =>
        cancelOwnAccountRecovery(mintCustomerScope({ userId: other.userId }), {
          recoveryId: r2.recoveryId,
          ip: IP,
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(
      await listUserRecoveries(mintCustomerScope({ userId: other.userId }), byCustomer.userId),
    ).toEqual([]);
    const own = mintCustomerScope({ userId: byCustomer.userId });
    expect((await listUserRecoveries(own, byCustomer.userId))[0]).toMatchObject({
      id: r2.recoveryId,
      status: "approved",
    });
    await cancelOwnAccountRecovery(own, { recoveryId: r2.recoveryId, ip: IP });
    expect(await row(r2.recoveryId)).toMatchObject({
      status: "cancelled",
      cancelSource: "customer",
      cancelledBy: byCustomer.userId,
    });

    const byLink = await member();
    const r3 = await openConfirmed(byLink, opener);
    await approve(approver, r3.recoveryId);
    await sendRecoveryNoticeMail(approver, r3.recoveryId);
    const link = await linkTokenIn(byLink.email, "moving to a new email");
    expect(
      result(await postLink(cancelLink, "/api/account/recovery/cancel", link.id, "A".repeat(43))),
    ).toBe("invalid");
    expect(
      result(await postLink(cancelLink, "/api/account/recovery/cancel", link.id, link.token)),
    ).toBe("cancelled");
    const cancelled = await row(r3.recoveryId);
    expect(cancelled).toMatchObject({
      status: "cancelled",
      cancelSource: "old_email",
      cancelledBy: null,
      newEmail: null,
      cancelTokenHash: null,
      confirmTokenHash: null,
    });
    expect(JSON.stringify(cancelled)).not.toContain(r3.newEmail);
    // Past the hold nothing happens to a cancelled request.
    await runAccountRecoveries(JOB);
    const [u] = await db().select().from(users).where(eq(users.id, byLink.userId));
    expect(u?.email).toBe(byLink.email);
    expect((await auditsFor(r3.recoveryId)).map((a) => a.meta)).toEqual(
      expect.arrayContaining([expect.objectContaining({ source: "old_email" })]),
    );
  });

  it("a request whose new address isn't confirmed within 72 hours is cancelled by the job", async () => {
    const m = await member();
    const opener = await admin("support");
    const { recoveryId } = await openAccountRecovery(opener, proofs(m));
    await db().transaction(async (tx) => {
      await tx.execute(
        sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_guard`,
      );
      await tx
        .update(accountRecoveries)
        .set({ openedAt: new Date(Date.now() - 73 * 3_600_000) })
        .where(eq(accountRecoveries.id, recoveryId));
      await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_guard`);
    });
    // The link can't be sent any more either.
    expect(await sendRecoveryConfirmMail(opener, recoveryId)).toEqual({ sent: false });
    const run = await runAccountRecoveries(JOB);
    expect(run.expired).toBeGreaterThanOrEqual(1);
    expect(await row(recoveryId)).toMatchObject({
      status: "cancelled",
      cancelSource: "system",
      newEmail: null,
    });
  });

  it("only admin owner and support act; the web role reads state columns only and never writes the table", async () => {
    const m = await member();
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(await appError(() => openAccountRecovery(scope, proofs(m)))).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(
        await appError(() => cancelAccountRecovery(scope, { recoveryId: newId(), ip: IP })),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await appError(() =>
          approveAccountRecovery(scope, { recoveryId: newId(), sessionId: "s", ip: IP }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
      // Straight at the definer: refused by the database too.
      expect(
        await pgCode(() =>
          withScope(scope, (q) =>
            q.execute(sql`SELECT * FROM public.account_recovery_approve(${newId()}::uuid)`),
          ),
        ),
      ).toBe(DENIED);
    }
    const support = await admin("support");
    const { recoveryId } = await openAccountRecovery(support, proofs(m));
    // The address, its key and the token hashes are not the web's to read; nor may it write the table.
    for (const column of [
      "new_email",
      "new_email_key",
      "confirm_token_hash",
      "cancel_token_hash",
      "old_email",
    ]) {
      expect(
        await pgCode(() =>
          withScope(support, (q) =>
            q.execute(sql`SELECT ${sql.identifier(column)} FROM account_recoveries LIMIT 1`),
          ),
        ),
        column,
      ).toBe(DENIED);
    }
    expect(
      await pgCode(() =>
        withScope(support, (q) =>
          q.execute(
            sql`UPDATE account_recoveries SET status = 'cancelled' WHERE id = ${recoveryId}::uuid`,
          ),
        ),
      ),
    ).toBe(DENIED);
    // A view-only read for the admin page: the state, never the address.
    const [seen] = await listUserRecoveries(support, m.userId);
    expect(seen).toMatchObject({ id: recoveryId, status: "open" });
    expect(Object.keys(seen ?? {})).not.toContain("newEmail");
  });
});

describe("[P2-13] account recovery: the old address must have been told", () => {
  it("a notice that never went (failed or dead-lettered) fails the request at the hold's end: alerted, audited, nothing moves", async () => {
    const m = await member();
    const opener = await admin("support");
    const approver = await admin("owner");
    const { recoveryId } = await openConfirmed(m, opener);
    await approve(approver, recoveryId);
    // The notice job failed every attempt: no notice_sent_at.
    await endHold(recoveryId, { noticeSent: false });
    const run = await runAccountRecoveries(JOB);
    expect(run.failed).toBeGreaterThanOrEqual(1);
    expect(await row(recoveryId)).toMatchObject({
      status: "failed",
      failure: "notice_unsent",
      newEmail: null,
      cancelTokenHash: null,
    });
    const [u] = await db().select().from(users).where(eq(users.id, m.userId));
    expect(u?.email).toBe(m.email);
    expect((await auditsFor(recoveryId)).map((x) => x.action)).toContain(
      "customer.recovery_failed",
    );
    const alerts = await db()
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.type, "account_recovery_alert"),
          sql`${notifications.payload}::text LIKE ${`%${recoveryId}%`}`,
        ),
      );
    expect(alerts.map((a) => (a.payload as { event: string }).event)).toContain("failed");
  });

  it("the 72 h hold counts from the notice when it went after the approval", async () => {
    const m = await member();
    const opener = await admin("support");
    const approver = await admin("owner");
    const { recoveryId } = await openConfirmed(m, opener);
    await approve(approver, recoveryId);
    await endHold(recoveryId);
    // The notice went (again) just now, e.g. a retried mail: the hold restarts from it.
    expect(await sendRecoveryNoticeMail(approver, recoveryId)).toEqual({ sent: true });
    const run = await runAccountRecoveries(JOB);
    expect(run).toMatchObject({ completed: 0, failed: 0 });
    expect(await row(recoveryId)).toMatchObject({ status: "approved" });
    // Even when called directly, the definer holds it.
    const skipped = await transaction(JOB, (tx) => completeRecovery(JOB, tx, recoveryId));
    expect(skipped).toEqual({ outcome: "skipped" });
    const [u] = await db().select().from(users).where(eq(users.id, m.userId));
    expect(u?.email).toBe(m.email);
  });

  it("only the worker marks the notice sent, at its own time, and only on an approved request", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");
    const mark = (scope: AdminScope | typeof JOB, id: string, at: ReturnType<typeof sql>) =>
      pgCode(() =>
        withScope(scope, (q) =>
          q.execute(
            sql`UPDATE account_recoveries SET notice_sent_at = ${at} WHERE id = ${id}::uuid`,
          ),
        ),
      );
    // Open (not approved): refused even at now(); the web role has no grant at all.
    const open = await openAccountRecovery(opener, proofs(await member()));
    expect(await mark(JOB, open.recoveryId, sql`now()`)).toBe(DENIED);
    expect(await mark(opener, open.recoveryId, sql`now()`)).toBe(DENIED);
    // Approved: a back-dated time or a clear is refused; now() is taken.
    const { recoveryId } = await openConfirmed(await member(), opener);
    await approve(approver, recoveryId);
    expect(await mark(JOB, recoveryId, sql`now() - interval '4 days'`)).toBe(DENIED);
    expect(await mark(JOB, recoveryId, sql`now()`)).toBeUndefined();
    expect(await mark(JOB, recoveryId, sql`NULL`)).toBe(DENIED);
  });
});

describe("[P2-13] account recovery: input, limits and the link routes' edges", () => {
  it("refuses an address that can't be one, and after 10 opens in an hour refuses (audited) before any proof is read", async () => {
    const m = await member();
    const opener = await admin("support");
    const bad = await appError(() =>
      openAccountRecovery(opener, proofs(m, { newEmail: "not an address" })),
    );
    expect(bad.code).toBe("VALIDATION");
    expect(bad.fieldErrors?.newEmail).toEqual([RECOVERY_MESSAGES.email]);

    for (let i = 0; i < RECOVERY_OPEN_LIMIT.max; i += 1) {
      await appError(() => openAccountRecovery(opener, proofs(m, { phone: "07400 999999" })));
    }
    const limited = await appError(() => openAccountRecovery(opener, proofs(m)));
    expect(limited.code).toBe("RATE_LIMITED");
    const refusals = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.actorId, opener.userId),
          eq(auditLogs.action, "customer.recovery_refused"),
        ),
      );
    expect(refusals.some((a) => (a.meta as { reason?: string }).reason === "rate_limited")).toBe(
      true,
    );
  });

  it("a link route answers another origin with 403, and an oversized or empty form with 'invalid'", async () => {
    const send = (headers: Record<string, string>, body: string) =>
      cancelLink(
        new Request(`${origin()}/api/account/recovery/cancel`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
          body,
        }),
      );
    const form = new URLSearchParams({ recoveryId: newId(), token: "A".repeat(43) }).toString();
    expect((await send({ origin: "https://evil.example" }, form)).status).toBe(403);
    expect(result(await send({ origin: origin(), "content-length": "5000" }, form))).toBe(
      "invalid",
    );
    expect(result(await send({ origin: origin() }, `token=${"x".repeat(2_000)}`))).toBe("invalid");
    // [P5-14] No declared length: read only up to the cap (C-231).
    const chunked = chunkedBody(100_000, { prefix: `${form}&x=` });
    const streamed = await cancelLink(
      new Request(`${origin()}/api/account/recovery/cancel`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: origin() },
        ...chunked.init,
      }),
    );
    expect(result(streamed)).toBe("invalid");
    expect(chunked.sent()).toBeLessThanOrEqual(2 * 1024);
    expect(result(await send({ origin: origin() }, ""))).toBe("invalid");
    expect(
      result(await postLink(confirmLink, "/api/account/recovery/confirm", "not-a-uuid", "short")),
    ).toBe("invalid");
  });
});

describe("[P2-13] account recovery: unknown and malformed requests, other roles", () => {
  it("approve and cancel answer not found for an unknown or malformed id; a finished request can't be cancelled; other admin roles are refused", async () => {
    const approver = await admin("owner");
    for (const id of [newId(), "not-a-uuid"]) {
      expect((await appError(() => approve(approver, id))).code).toBe("NOT_FOUND");
      expect(
        (await appError(() => cancelAccountRecovery(approver, { recoveryId: id, ip: IP }))).code,
      ).toBe("NOT_FOUND");
    }
    const m = await member();
    const opener = await admin("support");
    const { recoveryId } = await openAccountRecovery(opener, proofs(m));
    await cancelAccountRecovery(opener, { recoveryId, ip: IP });
    expect(
      await appError(() => cancelAccountRecovery(opener, { recoveryId, ip: IP })),
    ).toMatchObject({ code: "CONFLICT", message: RECOVERY_MESSAGES.finished });
    for (const role of ["moderator", "finance"] as const) {
      const other = await admin(role);
      expect((await appError(() => openAccountRecovery(other, proofs(m)))).code).toBe("FORBIDDEN");
      expect((await appError(() => approve(other, recoveryId))).code).toBe("FORBIDDEN");
      expect(
        (await appError(() => cancelAccountRecovery(other, { recoveryId, ip: IP }))).code,
      ).toBe("FORBIDDEN");
    }
  });
});

describe("[P2-13] account recovery on Me (step G3)", () => {
  const asCustomer = async <T>(userId: string, run: () => Promise<T>): Promise<T> =>
    runAsPrincipal(
      await loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() }),
      run,
    );

  it("Me shows its own approved move (masked address, hold end) and nobody else's; Cancel stops it, audited", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");
    const m = await member();
    const own = mintCustomerScope({ userId: m.userId });
    const r = await openConfirmed(m, opener);
    // Open (confirmed, not approved): nothing on Me yet.
    expect((await readMeNotices(own)).recovery).toBeNull();
    const { holdUntil } = await approve(approver, r.recoveryId);

    const notice = (await readMeNotices(own)).recovery;
    expect(notice).toEqual({
      recoveryId: r.recoveryId,
      changesAt: holdUntil,
      newEmailMasked: (await row(r.recoveryId))?.newEmailMasked,
    });
    expect(notice?.newEmailMasked).not.toBe(r.newEmail);
    expect(JSON.stringify(notice)).not.toContain(r.newEmail);

    // Another customer's Me shows nothing, and their Cancel names nothing they own.
    const other = await member();
    expect((await readMeNotices(mintCustomerScope({ userId: other.userId }))).recovery).toBeNull();
    const refused = await asCustomer(other.userId, () =>
      cancelMyRecoveryAction({ recoveryId: r.recoveryId }),
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect((await row(r.recoveryId))?.status).toBe("approved");

    // The customer's own Cancel stops it; Me then shows nothing; a second press says it has finished.
    const ok = await asCustomer(m.userId, () =>
      cancelMyRecoveryAction({ recoveryId: r.recoveryId.toUpperCase() }),
    );
    expect(ok).toEqual({ ok: true, data: { cancelled: true } });
    expect(await row(r.recoveryId)).toMatchObject({
      status: "cancelled",
      cancelSource: "customer",
      cancelledBy: m.userId,
      newEmail: null,
    });
    expect((await readMeNotices(own)).recovery).toBeNull();
    const again = await asCustomer(m.userId, () =>
      cancelMyRecoveryAction({ recoveryId: r.recoveryId }),
    );
    expect(again).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    const audits = await auditsFor(r.recoveryId);
    expect(audits.filter((a) => a.action === "customer.recovery_cancel")).toHaveLength(1);
    const cancelAudit = audits.find((a) => a.action === "customer.recovery_cancel");
    expect(cancelAudit?.actorId).toBe(m.userId);
    expect(cancelAudit?.meta).toMatchObject({ source: "customer", recoveryId: r.recoveryId });
  });

  it("hides a move whose hold has ended (the job's turn) and refuses a malformed id before anything is read", async () => {
    const opener = await admin("support");
    const approver = await admin("owner");
    const m = await member();
    const r = await openConfirmed(m, opener);
    await approve(approver, r.recoveryId);
    await endHold(r.recoveryId);
    expect((await readMeNotices(mintCustomerScope({ userId: m.userId }))).recovery).toBeNull();
    const bad = await asCustomer(m.userId, () => cancelMyRecoveryAction({ recoveryId: "nope" }));
    expect(bad).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  });
});
