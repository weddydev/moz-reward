import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminTeamRole } from "@/lib/admin-team";
import { newId } from "@/lib/id";
import { passwordLinkState } from "@/lib/password-reset";
import { staffResetTarget } from "@/lib/staff-second-factor";
import type * as AdminIp from "@/server/auth/admin-ip";
import { completePasswordReset, PASSWORD_RESET_MESSAGES } from "@/server/auth/password-reset";
import { type StepUpTarget, storeStepUpGrant } from "@/server/auth/step-up";
import { type AdminScope, mintAdminScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  adminMembers,
  auditLogs,
  outbox,
  passwordResets,
  sessions,
  shopStaff,
  twoFactors,
  users,
} from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import type * as Email from "@/server/integrations/email";
import { JobDeferral } from "@/server/jobs/defer";
import { HANDLERS } from "@/server/jobs/handlers";
import { JOBS } from "@/server/jobs/registry";
import { log } from "@/server/log";
import type * as RateLimit from "@/server/security/rate-limit";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import { readAdminShopDetail } from "@/server/services/admin-shops";
import { readAdminTeamPage, resetAdminSecondFactor } from "@/server/services/admin-team";
import {
  PASSWORD_LINK_LIMIT,
  PASSWORD_LINK_MESSAGES,
  passwordLinkLimitKey,
  type PasswordLinkInput,
  sendPasswordLink,
} from "@/server/services/password-link";
import { resetStaffSecondFactor } from "@/server/services/staff-second-factor";
import { makeAdmin, makeBreakGlass, makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

/**
 * P5-14 fu-A-pwreset step D (docs/plans/fu-A-pwreset.md rules 1, 4, 8 and 10): an admin owner's "Send password link", as
 * a service, with its mail job and what the two pages are told. The definer's own walls: password-reset.test.ts; using a
 * link: password-reset-service.test.ts.
 */
const hooks = vi.hoisted(() => ({
  downFor: undefined as string | undefined,
  mailDown: false,
  /** Set: the reason Resend gives for refusing every mail. */
  refused: undefined as string | undefined,
  /** Set: what would be mailed, kept here and not sent (the developers' mailbox is shared by every test file). */
  kept: null as string[] | null,
  offList: false,
}));
vi.mock("@/server/integrations/email", async (importOriginal) => {
  const actual = await importOriginal<typeof Email>();
  return {
    ...actual,
    sendEmail: (...a: Parameters<typeof Email.sendEmail>) => {
      if (hooks.kept) {
        hooks.kept.push(JSON.stringify(a));
        return Promise.resolve({ via: "smtp" as const });
      }
      if (hooks.refused)
        return Promise.reject(new actual.EmailProviderError("resend", hooks.refused));
      return hooks.mailDown ? Promise.reject(new Error("provider down")) : actual.sendEmail(...a);
    },
  };
});
vi.mock("@/server/auth/admin-ip", async (importOriginal) => {
  const actual = await importOriginal<typeof AdminIp>();
  return {
    ...actual,
    offList: (h: Headers | null) => (hooks.offList ? { ip: "203.0.113.9" } : actual.offList(h)),
  };
});
vi.mock("@/server/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimit>();
  const down = actual.createLimiter({
    eval: () => Promise.reject(new Error("Redis is down")),
  } as unknown as Parameters<typeof RateLimit.createLimiter>[0]);
  return {
    ...actual,
    limitOrThrow: (o: Parameters<typeof RateLimit.limitOrThrow>[0]) =>
      hooks.downFor && o.key.startsWith(hooks.downFor)
        ? actual.limitOrThrow(o, down)
        : actual.limitOrThrow(o),
  };
});
afterEach(() => {
  hooks.downFor = undefined;
  hooks.mailDown = false;
  hooks.refused = undefined;
  hooks.kept = null;
  hooks.offList = false;
  vi.restoreAllMocks();
});

// ── People ──────────────────────────────────────────────────────────────────────────────────────────────────────
const SESSIONS = new WeakMap<AdminScope, string>();
const sid = (scope: AdminScope): string => {
  const id = SESSIONS.get(scope) ?? newId();
  SESSIONS.set(scope, id);
  return id;
};
async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}
async function admin(role: AdminTeamRole = "owner", totp = true) {
  const user = await makeUser({ name: "Ada Admin" });
  await makeAdmin(user.id, role);
  if (totp) await withTotp(user.id);
  return { user, scope: mintAdminScope({ userId: user.id, role }) };
}
async function team() {
  const shop = await makeShop({ name: `Kettle ${newId().slice(-8)}` });
  const owner = await makeUser({ name: "Olivia Owner" });
  await makeStaff(shop.id, owner.id, "owner");
  await withTotp(owner.id);
  const member = await makeUser({ name: "Sam Staff" });
  await makeStaff(shop.id, member.id, "staff");
  await withTotp(member.id);
  return { shop, owner, member };
}

// ── The button ──────────────────────────────────────────────────────────────────────────────────────────────────
const grant = (by: AdminScope, userId: string) =>
  storeStepUpGrant({
    sessionId: sid(by),
    userId: by.userId,
    passwordLinkFor: userId,
    purpose: "admin-password-reset",
  });
const input = (
  by: AdminScope,
  userId: string,
  shopId: string | null,
  over: Partial<PasswordLinkInput> = {},
): PasswordLinkInput => ({
  userId,
  shopId,
  checkedBy: "met_in_person",
  sessionId: sid(by),
  ip: "local",
  ...over,
});
async function send(
  by: AdminScope,
  userId: string,
  shopId: string | null = null,
  over: Partial<PasswordLinkInput> = {},
) {
  await grant(by, userId);
  return sendPasswordLink(by, input(by, userId, shopId, over));
}
async function errorOf(run: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    throw err;
  }
  throw new Error("expected a refusal");
}

const linksOf = (userId: string) =>
  db()
    .select()
    .from(passwordResets)
    .where(eq(passwordResets.userId, userId))
    .orderBy(passwordResets.createdAt);
const outboxOf = (by: AdminScope) =>
  db().select().from(outbox).where(eq(outbox.scopeUserId, by.userId)).orderBy(outbox.createdAt);
const audits = (userId: string, action: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, userId), eq(auditLogs.action, action)))
    .orderBy(auditLogs.at);
const refusals = async (userId: string) =>
  (await audits(userId, "auth.password_reset_refused")).map((a) => ({
    actorId: a.actorId,
    reason: (a.meta as { reason: string }).reason,
  }));

/** The queued mail, run as the worker would run it, for the admin who queued it unless told otherwise. */
async function deliver(
  by: AdminScope,
  as: unknown = by,
  over: Record<string, string> = {},
  job: object = {},
) {
  const row = (await outboxOf(by)).filter((r) => r.jobName === "password-reset-admin-link").at(-1);
  if (!row) throw new Error("no mail queued");
  const { data } = row.payload as { data: Record<string, string> };
  return HANDLERS.email["password-reset-admin-link"](
    { ...data, ...over } as never,
    job as never,
    { scope: as } as never,
  );
}
const tokenIn = (text: string) => /#([A-Za-z0-9_-]{43})/.exec(text)?.[1] ?? "";
const NEW_PASSWORD = "a-brand-new-long-password-7";
const use = (token: string) =>
  completePasswordReset({ token, password: NEW_PASSWORD, ip: "local", headers: null });
const pastTheGuard = (change: ReturnType<typeof sql>) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });

describe("[P5-14] Send password link: what it does", () => {
  it("another admin, a shop owner and a staff member get one: ids only, on record with how they were checked, never shown", async () => {
    const boss = await admin();
    const colleague = await admin("support");
    const { shop, owner, member } = await team();
    const warn = vi.spyOn(log(), "warn");
    const info = vi.spyOn(log(), "info");
    const cases = [
      { user: colleague.user, shopId: null, checkedBy: "known_contact", targetRole: "admin" },
      { user: owner, shopId: shop.id, checkedBy: "rang_owner", targetRole: "owner" },
      { user: member, shopId: shop.id, checkedBy: "owner_confirmed", targetRole: "staff" },
    ] as const;
    for (const { user, shopId, checkedBy, targetRole } of cases) {
      expect(await send(boss.scope, user.id, shopId, { checkedBy })).toEqual({ queued: true });
      const [link, ...more] = await linksOf(user.id);
      expect(more).toEqual([]);
      expect(link).toMatchObject({
        channel: "admin",
        requestedBy: boss.user.id,
        tokenHash: null,
        mailedAt: null,
      });
      const job = (await outboxOf(boss.scope)).at(-1);
      expect(job).toMatchObject({ queue: "email", jobName: "password-reset-admin-link" });
      expect((job?.payload as { data: unknown }).data).toEqual({
        resetId: link?.id,
        userId: user.id,
      });
      const [sent] = await audits(user.id, "admin.password_reset_sent");
      expect(sent).toMatchObject({
        actorId: boss.user.id,
        entity: "user",
        meta: { resetId: link?.id, shopId, checkedBy, targetRole },
      });

      expect(await deliver(boss.scope)).toBe("sent");
      const mail = await latestEmailTo(user.email, { subject: "Choose a new password" });
      const token = tokenIn(mail.text);
      expect(token).not.toBe("");
      const kept = JSON.stringify([
        await outboxOf(boss.scope),
        await db().select().from(auditLogs).where(eq(auditLogs.entityId, user.id)),
        warn.mock.calls,
        info.mock.calls,
      ]);
      expect(kept).not.toContain(token);
      expect(kept).not.toContain(user.email);
    }
  });

  it("while Resend refuses mail the job waits and then mails it; over 2 h late it fails and mails nothing", async () => {
    const boss = await admin();
    const target = await admin("support");
    await send(boss.scope, target.user.id);
    const job = { timestamp: Date.now(), attemptsMade: 2, opts: { attempts: 3 } };
    const go = () => deliver(boss.scope, boss.scope, {}, job);
    hooks.refused = "http-503";
    await expect(go()).rejects.toBeInstanceOf(JobDeferral);
    expect(await countEmailsTo(target.user.email)).toBe(0);
    hooks.refused = undefined;
    expect(await go()).toBe("sent");
    expect(await countEmailsTo(target.user.email)).toBe(1);

    const late = await admin("support");
    await send(boss.scope, late.user.id);
    await pastTheGuard(
      sql`UPDATE password_resets SET created_at = now() - interval '121 minutes' WHERE user_id = ${late.user.id}::uuid`,
    );
    await expect(go()).rejects.toThrow("nothing mailed");
    expect(await countEmailsTo(late.user.email)).toBe(0);
  });

  it("the link signs nobody in and leaves two-step as it was; the other admin owners and the developers hear of an admin's", async () => {
    const boss = await admin();
    const target = await admin("finance");
    await db()
      .insert(sessions)
      .values({
        userId: target.user.id,
        token: newId(),
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const factors = () =>
      db().select().from(twoFactors).where(eq(twoFactors.userId, target.user.id));
    const before = await factors();
    await send(boss.scope, target.user.id);
    await deliver(boss.scope);
    const mail = await latestEmailTo(target.user.email, { subject: "Choose a new password" });
    expect(await use(tokenIn(mail.text))).toEqual({ changed: true });
    expect(await factors()).toEqual(before);
    expect(
      await db().select().from(sessions).where(eq(sessions.userId, target.user.id)),
    ).toHaveLength(0);
    const told = await db()
      .select({ jobName: outbox.jobName })
      .from(outbox)
      .where(sql`${outbox.payload}::text LIKE ${`%${target.user.id}%`}`);
    expect(told.map((j) => j.jobName).sort()).toEqual([
      "password-changed",
      "password-changed-alert",
      "password-reset-admin-link",
    ]);
    const owners = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        sql`${outbox.jobName} = 'password-changed-owner-notice' AND ${outbox.payload}::text LIKE ${`%${boss.user.id}%`}`,
      );
    expect(owners).toHaveLength(1);
    // The developers' alert names who sent it, by id.
    const [alert] = await db()
      .select()
      .from(outbox)
      .where(
        sql`${outbox.jobName} = 'password-changed-alert' AND ${outbox.payload}::text LIKE ${`%${target.user.id}%`}`,
      );
    const { data } = alert?.payload as { data: Record<string, string> };
    hooks.kept = [];
    await HANDLERS.email["password-changed-alert"](data as never, {} as never, {} as never);
    const alertMail = hooks.kept.join("");
    expect(alertMail).toContain("sentBy");
    expect(alertMail).toContain(boss.user.id);
    expect(alertMail).not.toContain(boss.user.email);
  });

  it("an admin uses it inside the admin network only: elsewhere it is dead, on record, and still works inside", async () => {
    const boss = await admin();
    const target = await admin("support");
    await send(boss.scope, target.user.id);
    await deliver(boss.scope);
    const token = tokenIn(
      (await latestEmailTo(target.user.email, { subject: "Choose a new password" })).text,
    );
    hooks.offList = true;
    expect(await errorOf(() => use(token))).toEqual({
      code: "NOT_FOUND",
      message: PASSWORD_RESET_MESSAGES.dead,
    });
    expect((await refusals(target.user.id)).at(-1)?.reason).toBe("network");
    hooks.offList = false;
    expect(await use(token)).toEqual({ changed: true });
  });
});

describe("[P5-14] Send password link: every refusal changes nothing and is on record", () => {
  /** Refused with this reason: no link, no mail, one audit row by the admin who tried. */
  async function refused(
    by: AdminScope,
    userId: string,
    run: () => Promise<unknown>,
    want: { reason: string; code: string; message?: string },
  ): Promise<void> {
    const links = await linksOf(userId);
    const mails = (await outboxOf(by)).length;
    const e = await errorOf(run);
    expect(e.code, want.reason).toBe(want.code);
    if (want.message) expect(e.message).toBe(want.message);
    expect(await linksOf(userId), want.reason).toEqual(links);
    expect(await outboxOf(by), want.reason).toHaveLength(mails);
    expect((await refusals(userId)).at(-1), want.reason).toEqual({
      actorId: by.userId,
      reason: want.reason,
    });
    expect(await audits(userId, "admin.password_reset_sent")).toHaveLength(links.length);
  }

  it.each(["support", "moderator", "finance"] as const)("%s may not", async (role) => {
    const { scope } = await admin(role);
    const { shop, member } = await team();
    await refused(scope, member.id, () => send(scope, member.id, shop.id), {
      reason: "not_owner",
      code: "FORBIDDEN",
    });
  });

  it("themself, the break-glass account, a removed admin, someone on no team", async () => {
    const boss = await admin();
    const sealed = await makeUser();
    await makeBreakGlass(sealed.id);
    await withTotp(sealed.id);
    const gone = await admin("support");
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, gone.user.id));
    const cases = [
      [boss.user.id, "self", "VALIDATION"],
      [sealed.id, "break_glass", "VALIDATION"],
      [gone.user.id, "removed_admin", "VALIDATION"],
      [(await makeUser()).id, "not_admin", "NOT_FOUND"],
    ] as const;
    for (const [userId, reason, code] of cases) {
      await limiterRedis().del(limiterKey(passwordLinkLimitKey(boss.user.id)));
      await refused(boss.scope, userId, () => send(boss.scope, userId), {
        reason,
        code,
        message: PASSWORD_LINK_MESSAGES[reason],
      });
    }
  });

  it("from a shop's page: another shop's person, someone removed, an admin; from the Team page: a shop's person", async () => {
    const boss = await admin();
    const a = await team();
    const b = await team();
    const removed = await makeUser();
    await withTotp(removed.id);
    await makeStaff(a.shop.id, removed.id, "staff", { active: false });
    await makeStaff(b.shop.id, removed.id, "staff");
    const colleague = await admin("support");
    await makeStaff(a.shop.id, colleague.user.id, "staff");
    const cases = [
      [b.member.id, a.shop.id, "not_member", "NOT_FOUND"],
      [removed.id, a.shop.id, "not_member", "NOT_FOUND"],
      [colleague.user.id, a.shop.id, "admin_here", "VALIDATION"],
      [a.member.id, null, "not_admin", "NOT_FOUND"],
    ] as const;
    for (const [userId, shopId, reason, code] of cases) {
      await refused(boss.scope, userId, () => send(boss.scope, userId, shopId), {
        reason,
        code,
        message: PASSWORD_LINK_MESSAGES[reason],
      });
    }
  });

  it("no two-step, no password, blocked", async () => {
    const boss = await admin();
    const bare = await admin("support", false);
    const noPassword = await admin("support");
    await db().delete(accounts).where(eq(accounts.userId, noPassword.user.id));
    const blocked = await admin("support");
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.user.id));
    for (const [userId, reason] of [
      [bare.user.id, "no_factor"],
      [noPassword.user.id, "no_password"],
      [blocked.user.id, "unavailable"],
    ] as const)
      await refused(boss.scope, userId, () => send(boss.scope, userId), {
        reason,
        code: "VALIDATION",
        message: PASSWORD_LINK_MESSAGES[reason],
      });
  });

  it("a check that isn't for their role: ringing an admin, an owner's word for an owner", async () => {
    const boss = await admin();
    const colleague = await admin("support");
    const { shop, owner, member } = await team();
    for (const [userId, shopId, checkedBy] of [
      [colleague.user.id, null, "rang_owner"],
      [owner.id, shop.id, "owner_confirmed"],
      [member.id, shop.id, "rang_owner"],
    ] as const)
      await refused(boss.scope, userId, () => send(boss.scope, userId, shopId, { checkedBy }), {
        reason: "check",
        code: "VALIDATION",
        message: PASSWORD_LINK_MESSAGES.check,
      });
  });

  it("a staff member who owns another shop: from that shop's page only, where an owner's word doesn't count", async () => {
    const boss = await admin();
    const a = await team();
    const b = await team();
    await makeStaff(a.shop.id, b.owner.id, "staff");
    await refused(
      boss.scope,
      b.owner.id,
      () => send(boss.scope, b.owner.id, a.shop.id, { checkedBy: "owner_confirmed" }),
      {
        reason: "owner_elsewhere",
        code: "VALIDATION",
        message: PASSWORD_LINK_MESSAGES.owner_elsewhere,
      },
    );
    await send(boss.scope, b.owner.id, b.shop.id);
    // Only an owner today counts, not one who has left that shop.
    const left = await team();
    await makeStaff(a.shop.id, left.owner.id, "staff");
    await makeStaff(left.shop.id, (await makeUser()).id, "owner");
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.userId, left.owner.id), eq(shopStaff.shopId, left.shop.id)));
    await send(boss.scope, left.owner.id, a.shop.id);
  });

  it("no step-up, one for another person, another session's, another admin's, or for a two-step reset", async () => {
    const boss = await admin();
    const other = await admin();
    const { shop, owner, member } = await team();
    const base = { sessionId: sid(boss.scope), userId: boss.user.id };
    const grants: (StepUpTarget | null)[] = [
      null,
      { ...base, passwordLinkFor: owner.id, purpose: "admin-password-reset" },
      { ...base, sessionId: newId(), passwordLinkFor: member.id, purpose: "admin-password-reset" },
      {
        ...base,
        userId: other.user.id,
        passwordLinkFor: member.id,
        purpose: "admin-password-reset",
      },
      {
        ...base,
        staffResetTarget: staffResetTarget(shop.id, member.id),
        purpose: "staff-2fa-reset",
      },
    ];
    for (const g of grants) {
      await limiterRedis().del(limiterKey(passwordLinkLimitKey(boss.user.id)));
      if (g) await storeStepUpGrant(g);
      await refused(
        boss.scope,
        member.id,
        () => sendPasswordLink(boss.scope, input(boss.scope, member.id, shop.id)),
        { reason: "step_up", code: "MFA_REQUIRED", message: PASSWORD_LINK_MESSAGES.stepUp },
      );
    }
    // The right one works once.
    await limiterRedis().del(limiterKey(passwordLinkLimitKey(boss.user.id)));
    await send(boss.scope, member.id, shop.id);
    expect(
      (await errorOf(() => sendPasswordLink(boss.scope, input(boss.scope, member.id, shop.id))))
        .code,
    ).toBe("MFA_REQUIRED");
  });

  it("rule 4, both ways: no link after a two-step reset, no two-step reset after a used link", async () => {
    const boss = await admin();
    const { shop, member } = await team();
    const colleague = await admin("support");
    const session = sid(boss.scope);
    const staffReset = async () => {
      await storeStepUpGrant({
        sessionId: session,
        userId: boss.user.id,
        staffResetTarget: staffResetTarget(shop.id, member.id),
        purpose: "staff-2fa-reset",
      });
      return resetStaffSecondFactor(boss.scope, {
        shopId: shop.id,
        userId: member.id,
        numberLost: false,
        checkedBy: "met_in_person",
        sessionId: session,
        ip: "local",
      });
    };
    const adminReset = async () => {
      await storeStepUpGrant({
        sessionId: session,
        userId: boss.user.id,
        teamTarget: `2fa-reset:${colleague.user.id}`,
        purpose: "admin-2fa-reset",
      });
      return resetAdminSecondFactor(boss.scope, {
        userId: colleague.user.id,
        sessionId: session,
        ip: "local",
      });
    };
    const people = [
      { user: member, shopId: shop.id, twoStep: staffReset },
      { user: colleague.user, shopId: null, twoStep: adminReset },
    ];
    for (const { user, shopId, twoStep } of people) {
      await send(boss.scope, user.id, shopId);
      await deliver(boss.scope);
      await use(tokenIn((await latestEmailTo(user.email, { subject: "Choose a new" })).text));
      expect((await errorOf(twoStep)).message).toContain("in the last 3 days");
      // Three days on, the two-step reset goes through, and now a password link doesn't.
      await pastTheGuard(sql`UPDATE password_resets SET used_at = used_at - interval '73 hours',
        created_at = created_at - interval '73 hours', mailed_at = mailed_at - interval '73 hours',
        expires_at = expires_at - interval '73 hours' WHERE user_id = ${user.id}::uuid`);
      await twoStep();
      await refused(boss.scope, user.id, () => send(boss.scope, user.id, shopId), {
        reason: "two_step_recent",
        code: "VALIDATION",
        message: PASSWORD_LINK_MESSAGES.two_step_recent,
      });
    }
  });

  it("5 an hour for each admin owner, tries included; Redis down is 503", async () => {
    expect(PASSWORD_LINK_LIMIT).toEqual({ max: 5, windowSec: 3_600 });
    const boss = await admin();
    const { shop, member } = await team();
    for (let i = 0; i < 4; i += 1) await send(boss.scope, member.id, shop.id);
    await errorOf(() => sendPasswordLink(boss.scope, input(boss.scope, member.id, shop.id)));
    await refused(boss.scope, member.id, () => send(boss.scope, member.id, shop.id), {
      reason: "limited",
      code: "RATE_LIMITED",
    });
    // Nobody else's allowance is touched.
    const other = await admin();
    await send(other.scope, member.id, shop.id);
    hooks.downFor = "password-link";
    const third = await admin();
    await refused(third.scope, member.id, () => send(third.scope, member.id, shop.id), {
      reason: "service_down",
      code: "UNAVAILABLE",
    });
  });

  it("two admin owners sending each other one at the same moment: one goes, the other is told to try again", async () => {
    const [a, b] = [await admin(), await admin()];
    await grant(a.scope, b.user.id);
    await grant(b.scope, a.user.id);
    let both: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([]);
    await db().transaction(async (tx) => {
      // Both have locked the other's account and stand before the new row, which needs their own.
      await tx.execute(sql`LOCK TABLE password_resets IN SHARE MODE`);
      both = Promise.allSettled([
        sendPasswordLink(a.scope, input(a.scope, b.user.id, null)),
        sendPasswordLink(b.scope, input(b.scope, a.user.id, null)),
      ]);
      // Asked on another connection: a transaction sees one snapshot of the activity.
      await expect
        .poll(async () => {
          const [w] = await db().execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event_type = 'Lock' AND query LIKE '%admin_password_reset_open%'
             AND pid <> pg_backend_pid()`);
          return w?.n;
        })
        .toBe(2);
    });
    const results = await both;
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.findIndex((r) => r.status === "rejected");
    expect((results[lost] as PromiseRejectedResult).reason).toMatchObject({
      code: "CONFLICT",
      message: PASSWORD_LINK_MESSAGES.busy,
    });
    const [loser, target] = lost === 0 ? [a, b] : [b, a];
    expect(await linksOf(target.user.id)).toHaveLength(0);
    expect(await outboxOf(loser.scope)).toHaveLength(0);
    expect(await refusals(target.user.id)).toEqual([{ actorId: loser.user.id, reason: "busy" }]);
    // The step-up wasn't spent: trying again just works.
    await sendPasswordLink(loser.scope, input(loser.scope, target.user.id, null));
    expect(await linksOf(target.user.id)).toHaveLength(1);
  });
});

describe("[P5-14] Send password link: the mail", () => {
  it("goes only for the admin owner who asked, to the person they asked for, while they are one", async () => {
    const boss = await admin();
    const other = await admin();
    const { shop, member } = await team();
    await send(boss.scope, member.id, shop.id);
    const stranger = await makeUser();
    const shopScope = mintShopScope({ userId: member.id, shopId: shop.id, role: "owner" });
    await deliver(boss.scope, shopScope);
    await deliver(boss.scope, other.scope);
    await deliver(boss.scope, boss.scope, { userId: stranger.id });
    for (const { email } of [member, stranger]) expect(await countEmailsTo(email)).toBe(0);
    expect((await linksOf(member.id))[0]?.tokenHash).toBeNull();

    await db()
      .update(adminMembers)
      .set({ role: "support" })
      .where(eq(adminMembers.userId, boss.user.id));
    await deliver(boss.scope);
    expect(await countEmailsTo(member.email)).toBe(0);
    expect((await refusals(member.id)).at(-1)?.reason).toBe("not_allowed");
  });

  it("the mailbox is the link's own person's: a payload or an audit row that names someone else mails nothing", async () => {
    const boss = await admin();
    const { shop, member, owner } = await team();
    const attacker = await makeUser();
    await send(boss.scope, member.id, shop.id);
    const [link] = await linksOf(member.id);
    const resetId = link?.id ?? "";
    // What a request could write by itself: an audit row that says the link was for another person.
    await db()
      .insert(auditLogs)
      .values({
        actorId: boss.user.id,
        actorRole: "admin",
        action: "admin.password_reset_sent",
        entity: "user",
        entityId: attacker.id,
        meta: { resetId, shopId: shop.id, checkedBy: "met_in_person", targetRole: "staff" },
      });
    await deliver(boss.scope, boss.scope, { userId: attacker.id });
    // The same through the public form's job, for an admin's link and for a self-service one.
    const own = newId();
    await db().insert(passwordResets).values({ id: own, userId: owner.id, channel: "self" });
    const selfJob = (data: { resetId: string; userId: string }) =>
      HANDLERS.email["password-reset-link"](data, {} as never, {} as never);
    for (const id of [resetId, own])
      expect(await selfJob({ resetId: id, userId: attacker.id })).toBe("skipped");
    expect(await selfJob({ resetId, userId: member.id })).toBe("skipped");
    for (const { email } of [attacker, member, owner]) expect(await countEmailsTo(email)).toBe(0);
    for (const id of [member.id, owner.id])
      expect((await linksOf(id))[0]).toMatchObject({ tokenHash: null, revokedAt: null });
    expect(await audits(attacker.id, "auth.password_reset_link_made")).toHaveLength(0);

    await deliver(boss.scope);
    expect(await countEmailsTo(member.email)).toBe(1);
  });

  it("runs as the admin who queued it, with ids only", () => {
    const def = JOBS.email["password-reset-admin-link"];
    expect(def.runAs).toBe("tenant");
    const ids = { resetId: newId(), userId: newId() };
    expect(def.schema.safeParse(ids).success).toBe(true);
    expect(def.schema.safeParse({ ...ids, email: "x@example.test" }).success).toBe(false);
  });
});

describe("[P5-14] what the two pages say about the last link", () => {
  const later = (ms: number) => new Date(Date.now() + ms);
  const minute = 60_000;

  it("on its way, then sent only once a provider took it, then expired; not sent after 5 minutes; used", async () => {
    const boss = await admin();
    const { shop, member } = await team();
    const state = async (now = new Date()) => {
      const page = await readAdminShopDetail(boss.scope, shop.id);
      const link = page.passwordLinks?.get(member.id);
      return link ? passwordLinkState(link, now) : null;
    };
    expect(await state()).toBeNull();
    await send(boss.scope, member.id, shop.id);
    expect(await state()).toBe("sending");
    hooks.mailDown = true;
    await expect(deliver(boss.scope)).rejects.toThrow();
    expect(await state()).toBe("sending");
    expect(await state(later(6 * minute))).toBe("not_sent");
    hooks.mailDown = false;
    await deliver(boss.scope);
    expect(await state(later(6 * minute))).toBe("sent");
    expect(await state(later(31 * minute))).toBe("expired");
    const [row] = await linksOf(member.id);
    const page = await readAdminShopDetail(boss.scope, shop.id);
    expect(page.passwordLinks?.get(member.id)?.expiresAt).toEqual(row?.expiresAt);
    await use(tokenIn((await latestEmailTo(member.email, { subject: "Choose a new" })).text));
    expect(await state()).toBe("used");
  });

  it("not sent at once when the person may no longer have one; nothing once two-step was reset", async () => {
    const boss = await admin();
    const target = await admin("support");
    const state = async () => {
      const link = (await readAdminTeamPage(boss.scope)).passwordLinks.get(target.user.id);
      return link ? passwordLinkState(link, new Date()) : null;
    };
    await send(boss.scope, target.user.id);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, target.user.id));
    await deliver(boss.scope);
    expect(await state()).toBe("not_sent");
    await db().update(users).set({ blockedAt: null }).where(eq(users.id, target.user.id));
    await send(boss.scope, target.user.id);
    await deliver(boss.scope);
    expect(await state()).toBe("sent");
    const session = sid(boss.scope);
    await storeStepUpGrant({
      sessionId: session,
      userId: boss.user.id,
      teamTarget: `2fa-reset:${target.user.id}`,
      purpose: "admin-2fa-reset",
    });
    await resetAdminSecondFactor(boss.scope, {
      userId: target.user.id,
      sessionId: session,
      ip: "local",
    });
    expect(await state()).toBeNull();
  });

  it("support isn't told, and a shop's page tells nothing of another shop's people", async () => {
    const boss = await admin();
    const support = await admin("support");
    const a = await team();
    const b = await team();
    await send(boss.scope, a.member.id, a.shop.id);
    expect((await readAdminShopDetail(support.scope, a.shop.id)).passwordLinks).toBeNull();
    expect((await readAdminShopDetail(boss.scope, b.shop.id)).passwordLinks?.size).toBe(0);
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.userId, a.member.id), sql`shop_id = ${a.shop.id}::uuid`));
    expect((await readAdminShopDetail(boss.scope, a.shop.id)).passwordLinks?.size).toBe(0);
  });
});
