import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminTeamRole } from "@/lib/admin-team";
import { newId } from "@/lib/id";
import { resetLinkState, staffResetTarget } from "@/lib/staff-second-factor";
import { storeStepUpGrant } from "@/server/auth/step-up";
import {
  type AdminScope,
  mintAdminScope,
  mintShopScope,
  tenantScopeFromOutbox,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  adminMembers,
  auditLogs,
  outbox,
  sessions,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import type * as Email from "@/server/integrations/email";
import { sendAdminOwnerAlert } from "@/server/jobs/admin-team-mail";
import { JOBS } from "@/server/jobs/registry";
import {
  sendStaffSecondFactorAlert,
  sendStaffSecondFactorLink,
  sendStaffSecondFactorNotice,
} from "@/server/jobs/staff-second-factor-mail";
import { log } from "@/server/log";
import { alertRecipients } from "@/server/ops/alerts";
import type * as Repo from "@/server/repos/staff-second-factor";
import { inviteTokenHash } from "@/server/security/invite-token";
import type * as RateLimit from "@/server/security/rate-limit";
import { limiterRedis } from "@/server/security/rate-limit";
import { readAdminShopDetail } from "@/server/services/admin-shops";
import { inviteStaff, readStaffPage, resendInvite, revokeInvite } from "@/server/services/staff";
import { sendQueuedInvite } from "@/server/services/staff-invite-mail";
import {
  resetStaffSecondFactor,
  STAFF_RESET_LIMIT_KEYS,
  STAFF_RESET_LIMITS,
  STAFF_RESET_MESSAGES,
  type StaffResetInput,
} from "@/server/services/staff-second-factor";
import { makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { countEmailsTo, firstLink, latestEmailTo } from "../support/mailpit";

/**
 * P5-14 fu-A-mfareset step C (docs/plans/fu-A-mfareset.md rules 1–3, 6–8): the admin owner's reset of a shop member's
 * second factor as a service, its limits, notices, mail jobs and audit rows, what the shop page is told, and how the
 * Staff page treats the open link. The definer's own walls: staff-second-factor.test.ts.
 */

const hooks = vi.hoisted(() => ({
  /** A database error after the definer has run: everything it did must go with it. */
  dbCode: undefined as string | undefined,
  /** The limiter key prefix for which Redis is "down". */
  downFor: undefined as string | undefined,
  /** The email providers are down. */
  mailDown: false,
}));
vi.mock("@/server/integrations/email", async (importOriginal) => {
  const actual = await importOriginal<typeof Email>();
  return {
    ...actual,
    sendEmail: (...a: Parameters<typeof Email.sendEmail>) =>
      hooks.mailDown ? Promise.reject(new Error("provider down")) : actual.sendEmail(...a),
  };
});
vi.mock("@/server/repos/staff-second-factor", async (importOriginal) => {
  const actual = await importOriginal<typeof Repo>();
  return {
    ...actual,
    resetStaffSecondFactorRow: async (...a: Parameters<typeof Repo.resetStaffSecondFactorRow>) => {
      const r = await actual.resetStaffSecondFactorRow(...a);
      if (hooks.dbCode) throw Object.assign(new Error("db"), { cause: { code: hooks.dbCode } });
      return r;
    },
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

const pastTheGuard = (change: ReturnType<typeof sql>) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });

beforeEach(async () => {
  // The definer counts the last 24 h platform-wide: earlier tests' resets become older ones.
  await pastTheGuard(sql`UPDATE staff_invites SET created_at = created_at - interval '2 days',
    expires_at = expires_at - interval '2 days' WHERE kind = 'reenrol'`);
  await limiterRedis().del(`${env().REDIS_KEY_PREFIX}rl:${STAFF_RESET_LIMIT_KEYS.platform()}`);
});
afterEach(() => {
  hooks.dbCode = undefined;
  hooks.downFor = undefined;
  hooks.mailDown = false;
  vi.restoreAllMocks();
});

const SESSIONS = new WeakMap<AdminScope, string>();
const sid = (scope: AdminScope): string => {
  const id = SESSIONS.get(scope) ?? newId();
  SESSIONS.set(scope, id);
  return id;
};

async function newAdmin(role: AdminTeamRole = "owner"): Promise<AdminScope> {
  const user = await makeUser({ name: "Ada Admin" });
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** A shop with an owner and a staff member, both protected and signed in. */
async function team() {
  const shop = await makeShop({ name: `Kettle ${newId().slice(0, 8)}` });
  const owner = await makeUser({ name: "Olivia Owner" });
  await makeStaff(shop.id, owner.id, "owner");
  const member = await makeUser({ name: "Sam Staff" });
  await makeStaff(shop.id, member.id, "staff", { perAwardLimit: 150 });
  await protect(owner.id);
  await protect(member.id);
  return { shop, owner, member };
}

async function protect(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
  await signIn(userId);
}

/** A team change ends the person's sessions (0006), so a test that made one signs them in again. */
const signIn = (userId: string) =>
  db()
    .insert(sessions)
    .values({ userId, token: newId(), expiresAt: new Date(Date.now() + 3_600_000) });

const grant = (admin: AdminScope, shopId: string, userId: string) =>
  storeStepUpGrant({
    sessionId: sid(admin),
    userId: admin.userId,
    staffResetTarget: staffResetTarget(shopId, userId),
    purpose: "staff-2fa-reset",
  });

const input = (
  admin: AdminScope,
  shopId: string,
  userId: string,
  over: Partial<StaffResetInput> = {},
): StaffResetInput => ({
  shopId,
  userId,
  numberLost: false,
  checkedBy: "owner_confirmed",
  sessionId: sid(admin),
  ip: "local",
  ...over,
});

/** The reset with its step-up. */
async function reset(
  admin: AdminScope,
  shopId: string,
  userId: string,
  over: Partial<StaffResetInput> = {},
) {
  await grant(admin, shopId, userId);
  return resetStaffSecondFactor(admin, input(admin, shopId, userId, over));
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

async function factorsOf(userId: string) {
  const [f, s, l] = await Promise.all([
    db().select({ id: twoFactors.id }).from(twoFactors).where(eq(twoFactors.userId, userId)),
    db().select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)),
    db()
      .select({ id: staffInvites.id })
      .from(staffInvites)
      .where(
        and(
          eq(staffInvites.targetUserId, userId),
          isNull(staffInvites.revokedAt),
          isNull(staffInvites.acceptedAt),
        ),
      ),
  ]);
  return { factors: f.length, sessions: s.length, links: l.length };
}
const UNCHANGED = { factors: 1, sessions: 1, links: 0 };

const outboxOf = (admin: AdminScope) =>
  db().select().from(outbox).where(eq(outbox.scopeUserId, admin.userId));
const auditOf = (action: string, entityId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));
const reasonsFor = async (userId: string) =>
  (await auditOf("staff.second_factor_reset_refused", userId)).map(
    (a) => (a.meta as { reason: string }).reason,
  );

async function link(userId: string) {
  const [row] = await db()
    .select()
    .from(staffInvites)
    .where(and(eq(staffInvites.targetUserId, userId), eq(staffInvites.kind, "reenrol")))
    .orderBy(sql`created_at DESC`)
    .limit(1);
  if (!row) throw new Error("no link");
  return row;
}

describe("[P5-14] resetStaffSecondFactor: what a reset does", () => {
  it("clears the factor and sessions, queues the mails and audits both answers, with no token or address anywhere", async () => {
    const lines: unknown[] = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(log(), level).mockImplementation((...a: unknown[]) => void lines.push(a));
    }
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    const second = await makeShop();
    await makeStaff(second.id, member.id, "staff");
    await makeStaff(second.id, owner.id, "owner"); // an owner of both shops hears once
    const secondOwner = await makeUser({ name: "Priya Partner" });
    await makeStaff(second.id, secondOwner.id, "owner");
    const gone = await makeUser();
    await makeStaff(shop.id, gone.id, "owner", { active: false });
    await signIn(owner.id);
    await signIn(member.id);

    const answer = await reset(admin, shop.id, member.id);
    expect(answer).toEqual({ reset: true, otherShops: 1 });
    expect(await factorsOf(member.id)).toEqual({ factors: 0, sessions: 0, links: 1 });
    expect(await factorsOf(owner.id)).toEqual(UNCHANGED);

    const row = await link(member.id);
    const queued = await outboxOf(admin);
    const jobs = (name: string) =>
      queued.filter((o) => o.jobName === name).map((o) => (o.payload as { data: unknown }).data);
    expect(jobs("staff-second-factor-link")).toEqual([{ inviteId: row.id }]);
    expect(jobs("staff-second-factor-notice")).toHaveLength(2);
    expect(jobs("staff-second-factor-notice")).toEqual(
      expect.arrayContaining([
        { ownerId: owner.id, shopId: shop.id, userId: member.id },
        { ownerId: secondOwner.id, shopId: second.id, userId: member.id },
      ]),
    );
    // Under a name of its own: a worker of the release before defers it, and would dead-letter a new event it can't read.
    expect(jobs("admin-owner-alert")).toEqual([]);
    expect(jobs("staff-second-factor-owner-alert")).toEqual([{ exceptUserId: admin.userId }]);
    expect(
      JOBS.email["admin-owner-alert"].schema.safeParse({
        event: "staff_second_factor_reset",
        exceptUserId: admin.userId,
      }).success,
    ).toBe(false);
    expect(jobs("staff-second-factor-alert")).toEqual([
      {
        shopId: shop.id,
        userId: member.id,
        inviteId: row.id,
        numberLost: false,
        checkedBy: "owner_confirmed",
        at: expect.any(String) as string,
      },
    ]);
    expect(queued).toHaveLength(5);

    const audits = await auditOf("staff.second_factor_reset", member.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: admin.userId, entity: "user" });
    expect(audits[0]?.meta).toMatchObject({
      shopId: shop.id,
      inviteId: row.id,
      numberLost: false,
      checkedBy: "owner_confirmed",
      targetRole: "staff",
      revokedInvites: 0,
      otherShops: 1,
    });

    const said = JSON.stringify([answer, queued, audits, lines]);
    for (const secret of [member.email, owner.email, secondOwner.email, row.tokenHash]) {
      expect(said).not.toContain(secret);
    }
  });

  it("an owner can be reset too, and the step-up is spent: a second reset needs a new one", async () => {
    const admin = await newAdmin();
    const { shop, owner } = await team();
    await grant(admin, shop.id, owner.id);
    const answers = input(admin, shop.id, owner.id, {
      numberLost: true,
      checkedBy: "met_in_person",
    });
    await resetStaffSecondFactor(admin, answers);
    const first = await link(owner.id);
    expect(await errorOf(() => resetStaffSecondFactor(admin, answers))).toEqual({
      code: "MFA_REQUIRED",
      message: STAFF_RESET_MESSAGES.stepUp,
    });
    expect((await link(owner.id)).id).toBe(first.id); // the refused one kept nothing
    await reset(admin, shop.id, owner.id, { checkedBy: "rang_owner" });
    expect((await link(owner.id)).id).not.toBe(first.id);
    const roles = (await auditOf("staff.second_factor_reset", owner.id)).map(
      (a) => (a.meta as { targetRole: string }).targetRole,
    );
    expect(roles).toEqual(["owner", "owner"]);
    const [old] = await db().select().from(staffInvites).where(eq(staffInvites.id, first.id));
    expect(old?.revokedAt).not.toBeNull();
  });
});

describe("[P5-14] resetStaffSecondFactor: every refusal changes nothing and is audited", () => {
  it.each(["support", "moderator", "finance"] as const)("a %s admin", async (role) => {
    const admin = await newAdmin(role);
    const { shop, member } = await team();
    expect((await errorOf(() => reset(admin, shop.id, member.id))).code).toBe("FORBIDDEN");
    expect(await factorsOf(member.id)).toEqual(UNCHANGED);
    expect(await reasonsFor(member.id)).toEqual(["not_owner"]);
    expect(await outboxOf(admin)).toHaveLength(0);
  });

  it("no step-up, another person's, another shop's, another session's, another purpose's", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    const other = await makeShop();
    await makeStaff(other.id, member.id, "staff");
    await signIn(member.id);
    await grant(admin, shop.id, owner.id);
    await grant(admin, other.id, member.id);
    await storeStepUpGrant({
      sessionId: newId(),
      userId: admin.userId,
      staffResetTarget: staffResetTarget(shop.id, member.id),
      purpose: "staff-2fa-reset",
    });
    await storeStepUpGrant({
      sessionId: sid(admin),
      userId: admin.userId,
      shopId: shop.id,
      purpose: "shop-close",
    });
    for (const sessionId of [sid(admin), undefined]) {
      const e = await errorOf(() =>
        resetStaffSecondFactor(admin, input(admin, shop.id, member.id, { sessionId })),
      );
      expect(e.code).toBe("MFA_REQUIRED");
    }
    expect(await factorsOf(member.id)).toEqual(UNCHANGED);
    expect(await outboxOf(admin)).toHaveLength(0);
    expect(await auditOf("staff.second_factor_reset", member.id)).toHaveLength(0);
    expect(await reasonsFor(member.id)).toEqual(["step_up", "step_up"]);
  });

  it("themselves, an admin, someone who owns another shop, a removed member, shop B's person under shop A's id", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await makeStaff(shop.id, admin.userId, "staff");
    const colleague = await makeUser();
    await makeAdmin(colleague.id, "support");
    await makeStaff(shop.id, colleague.id, "staff");
    const elsewhere = await makeUser();
    await makeStaff(shop.id, elsewhere.id, "staff");
    await makeStaff((await makeShop()).id, elsewhere.id, "owner");
    const removed = await makeUser();
    await makeStaff(shop.id, removed.id, "staff", { active: false });
    const b = await team();
    const cases = [
      [admin.userId, "self", "VALIDATION"],
      [colleague.id, "admin", "VALIDATION"],
      [elsewhere.id, "owner_elsewhere", "VALIDATION"],
      [removed.id, "not_member", "NOT_FOUND"],
      [b.member.id, "not_member", "NOT_FOUND"],
    ] as const;
    for (const [userId, reason, code] of cases) {
      // The colleague is protected through the admin team; the two others here get a factor to lose.
      if (userId !== b.member.id) await protect(userId);
      if (reason === "admin") await limiterRedis().del(limitKey("adminHour", admin.userId));
      expect(await errorOf(() => reset(admin, shop.id, userId))).toEqual({
        code,
        message: STAFF_RESET_MESSAGES[reason],
      });
      expect(await factorsOf(userId)).toEqual(UNCHANGED);
      expect(await reasonsFor(userId)).toEqual([reason]);
    }
    expect(await outboxOf(admin)).toHaveLength(0);
    expect(await factorsOf(member.id)).toEqual(UNCHANGED);
  });

  it("a lost number with a check that rings it", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await grant(admin, shop.id, member.id);
    for (const checkedBy of ["rang_owner", "owner_confirmed"] as const) {
      const e = await errorOf(() =>
        resetStaffSecondFactor(
          admin,
          input(admin, shop.id, member.id, { numberLost: true, checkedBy }),
        ),
      );
      expect(e).toEqual({ code: "VALIDATION", message: STAFF_RESET_MESSAGES.check });
    }
    expect(await factorsOf(member.id)).toEqual(UNCHANGED);
    expect(await reasonsFor(member.id)).toEqual(["check", "check"]);
    const [audit] = await auditOf("staff.second_factor_reset_refused", member.id);
    expect(audit).toMatchObject({ actorId: admin.userId, entity: "user" });
    expect(audit?.meta).toEqual({ shopId: shop.id, reason: "check" });
  });

  it("a check that isn't for their role: an owner's own word for an owner, ringing a staff member as if they were one", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    for (const [id, checkedBy] of [
      [owner.id, "owner_confirmed"],
      [member.id, "rang_owner"],
    ] as const) {
      await signIn(id);
      const before = await factorsOf(id);
      const e = await errorOf(() => reset(admin, shop.id, id, { checkedBy }));
      expect(e).toEqual({ code: "VALIDATION", message: STAFF_RESET_MESSAGES.checkRole });
      expect(await factorsOf(id)).toEqual(before);
      expect(await reasonsFor(id)).toEqual(["check"]);
    }
    expect(await outboxOf(admin)).toHaveLength(0);
  });

  it.each(["23505", "40001", "40P01"])(
    "a change at the same moment (%s): try again, and nothing the definer did is kept",
    async (code) => {
      const admin = await newAdmin();
      const { shop, member } = await team();
      hooks.dbCode = code;
      expect(await errorOf(() => reset(admin, shop.id, member.id))).toEqual({
        code: "CONFLICT",
        message: STAFF_RESET_MESSAGES.busy,
      });
      expect(await factorsOf(member.id)).toEqual(UNCHANGED);
      expect(await outboxOf(admin)).toHaveLength(0);
      expect(await reasonsFor(member.id)).toEqual(["busy"]);
      hooks.dbCode = undefined;
      // The step-up wasn't spent, so trying again just works.
      await resetStaffSecondFactor(admin, input(admin, shop.id, member.id));
      expect((await factorsOf(member.id)).factors).toBe(0);
    },
  );
});

const limitKey = (kind: "adminHour" | "adminDay" | "person", id: string) =>
  `${env().REDIS_KEY_PREFIX}rl:${STAFF_RESET_LIMIT_KEYS[kind](id)}`;
/** Fills a limit's window as if `n` resets had just happened. */
async function used(key: string, n: number): Promise<void> {
  const now = Date.now();
  for (let i = 0; i < n; i++) await limiterRedis().zadd(key, now, `${String(i)}-${newId()}`);
}

describe("[P5-14] resetStaffSecondFactor: limits (rule 7)", () => {
  it("the numbers: 5 an hour and 10 a day per admin, 3 a day per person, 20 a day in all", () => {
    expect(STAFF_RESET_LIMITS).toEqual({
      adminHour: { max: 5, windowSec: 3_600 },
      adminDay: { max: 10, windowSec: 86_400 },
      person: { max: 3, windowSec: 86_400 },
      platform: { max: 20, windowSec: 86_400 },
    });
  });

  it.each(["adminHour", "adminDay", "person", "platform"] as const)(
    "%s: one more than the limit is refused, the last one within it works",
    async (kind) => {
      const admin = await newAdmin();
      const { shop, member } = await team();
      const id = kind === "person" ? member.id : admin.userId;
      const key =
        kind === "platform"
          ? `${env().REDIS_KEY_PREFIX}rl:${STAFF_RESET_LIMIT_KEYS.platform()}`
          : limitKey(kind, id);
      await used(key, STAFF_RESET_LIMITS[kind].max - 1);
      await reset(admin, shop.id, member.id);
      const last = await link(member.id);
      await protect(member.id);
      expect((await errorOf(() => reset(admin, shop.id, member.id))).code).toBe("RATE_LIMITED");
      expect((await factorsOf(member.id)).factors).toBe(1);
      expect((await link(member.id)).id).toBe(last.id);
      expect(await reasonsFor(member.id)).toEqual(["limited"]);
    },
  );

  it("without the step-up, tries never use up the person's or the platform's allowance", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await errorOf(() => resetStaffSecondFactor(admin, input(admin, shop.id, member.id)));
    expect(await limiterRedis().zcard(limitKey("person", member.id))).toBe(0);
    expect(await limiterRedis().zcard(limitKey("adminHour", admin.userId))).toBe(1);
  });

  it("the database's own count refuses even when Redis has forgotten", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    for (let i = 0; i < 3; i++) await reset(admin, shop.id, member.id);
    await limiterRedis().del(limitKey("person", member.id));
    await protect(member.id);
    expect(await errorOf(() => reset(admin, shop.id, member.id))).toEqual({
      code: "RATE_LIMITED",
      message: STAFF_RESET_MESSAGES.limited,
    });
    expect((await factorsOf(member.id)).factors).toBe(1);
  });

  it.each([
    "staff-2fa-reset:admin-hour",
    "staff-2fa-reset:admin-day",
    "staff-2fa-reset:person",
    "staff-2fa-reset:platform",
  ])("Redis down for %s: refused as unavailable, nothing changed", async (prefix) => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await grant(admin, shop.id, member.id);
    hooks.downFor = prefix;
    const e = await errorOf(() => resetStaffSecondFactor(admin, input(admin, shop.id, member.id)));
    expect(e.code).toBe("UNAVAILABLE");
    expect(await factorsOf(member.id)).toEqual(UNCHANGED);
    expect(await outboxOf(admin)).toHaveLength(0);
    expect(await reasonsFor(member.id)).toEqual(["service_down"]);
  });
});

describe("[P5-14] the reset's mails", () => {
  it("the link goes once, with a token made for the mail; the row is stamped and audited; used, it is never sent again", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await reset(admin, shop.id, member.id);
    const queued = await link(member.id);
    expect(await stateFor(admin, shop.id, member.id)).toBe("sending");
    const scope = await jobScope(admin, "staff-second-factor-link");
    expect(await sendStaffSecondFactorLink(scope, queued.id)).toBe("sent");
    const mail = await latestEmailTo(member.email);
    expect(mail.subject).toBe("Set up two-step verification for Moz Rewards again");
    expect(mail.text).toContain(shop.name);
    const token = new URL(firstLink(mail.text) ?? "").searchParams.get("token") ?? "";
    const sent = await link(member.id);
    expect(sent.tokenHash).toBe(inviteTokenHash(token));
    expect(sent.tokenHash).not.toBe(queued.tokenHash);
    expect(sent.sendCount).toBe(2);
    expect(Math.abs(sent.expiresAt.getTime() - Date.now() - 86_400_000)).toBeLessThan(60_000);
    expect(await stateFor(admin, shop.id, member.id)).toBe("sent");
    const [audit] = await auditOf("staff.second_factor_link_sent", queued.id);
    expect(audit).toMatchObject({ actorId: admin.userId, entity: "staff_invite" });
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(JSON.stringify(audit)).not.toContain(member.email);

    // They have enrolled with it: a late retry of the job mails nothing and leaves the row alone.
    await pastTheGuard(
      sql`UPDATE staff_invites SET enrolled_user_id = ${member.id}::uuid, enrolled_session_id = ${newId()}::uuid, enrolled_at = now() WHERE id = ${queued.id}::uuid`,
    );
    expect(await sendStaffSecondFactorLink(scope, queued.id)).toBe("skipped");
    expect((await link(member.id)).tokenHash).toBe(sent.tokenHash);
    expect(await countEmailsTo(member.email)).toBe(1);
  });

  it("the admin lost the role before the mail: nothing is sent, and the page says so once it is late", async () => {
    const admin = await newAdmin();
    const viewer = await newAdmin();
    const { shop, member } = await team();
    await reset(admin, shop.id, member.id);
    const row = await link(member.id);
    await db()
      .update(adminMembers)
      .set({ role: "support" })
      .where(eq(adminMembers.userId, admin.userId));
    const scope = await jobScope(admin, "staff-second-factor-link");
    expect(await sendStaffSecondFactorLink(scope, row.id)).toBe("skipped");
    expect(await sendStaffSecondFactorLink(viewer, row.id)).toBe("skipped"); // not theirs to send
    expect(
      await sendStaffSecondFactorLink(
        mintShopScope({ userId: member.id, shopId: shop.id, role: "owner" }),
        row.id,
      ),
    ).toBe("skipped");
    expect(await countEmailsTo(member.email)).toBe(0);
    await pastTheGuard(
      sql`UPDATE staff_invites SET created_at = now() - interval '6 minutes' WHERE id = ${row.id}::uuid`,
    );
    expect(await stateFor(viewer, shop.id, member.id)).toBe("not_sent");
  });

  it("the provider fails: no link_sent row, and the page never says the link works; the retry that gets through does", async () => {
    const admin = await newAdmin();
    const { shop, member } = await team();
    await reset(admin, shop.id, member.id);
    const row = await link(member.id);
    const scope = await jobScope(admin, "staff-second-factor-link");
    hooks.mailDown = true;
    await expect(sendStaffSecondFactorLink(scope, row.id)).rejects.toThrow("provider down");
    expect(await countEmailsTo(member.email)).toBe(0);
    expect(await auditOf("staff.second_factor_link_sent", row.id)).toHaveLength(0);
    // A provider that times out may still have delivered the mail: the live link it carries is on record.
    const [made] = await auditOf("staff.second_factor_link_made", row.id);
    expect(made).toMatchObject({ actorId: admin.userId, entity: "staff_invite" });
    expect(made?.meta).toEqual({ shopId: shop.id, sendCount: 2 });
    expect(await stateFor(admin, shop.id, member.id)).toBe("sending");
    await pastTheGuard(
      sql`UPDATE staff_invites SET created_at = now() - interval '6 minutes' WHERE id = ${row.id}::uuid`,
    );
    expect(await stateFor(admin, shop.id, member.id)).toBe("not_sent");

    hooks.mailDown = false;
    expect(await sendStaffSecondFactorLink(scope, row.id)).toBe("sent");
    expect(await auditOf("staff.second_factor_link_sent", row.id)).toHaveLength(1);
    expect(await auditOf("staff.second_factor_link_made", row.id)).toHaveLength(2);
    expect(await stateFor(admin, shop.id, member.id)).toBe("sent");

    // A repeat of the job puts a new token on the row: the mailed one is dead, so until the new one goes it isn't sent.
    hooks.mailDown = true;
    await expect(sendStaffSecondFactorLink(scope, row.id)).rejects.toThrow("provider down");
    expect(await stateFor(admin, shop.id, member.id)).toBe("not_sent");
  });

  it("the notices reach the shops' other owners and the other admin owners, without a link; the alert reaches the developers", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    await reset(admin, shop.id, member.id);
    await sendStaffSecondFactorNotice({ ownerId: owner.id, shopId: shop.id, userId: member.id });
    const notice = await latestEmailTo(owner.email);
    expect(notice.subject).toBe(`Two-step verification was reset at ${shop.name}`);
    expect(notice.text).toContain("Sam");
    expect(notice.text).not.toContain("Sam Staff");
    expect(notice.text).not.toContain(member.email);
    expect(notice.text).not.toContain("token=");
    // No longer an owner when the mail goes: nothing for them.
    await db()
      .update(shopStaff)
      .set({ role: "owner" })
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, member.id)));
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, owner.id)));
    expect(
      await sendStaffSecondFactorNotice({ ownerId: owner.id, shopId: shop.id, userId: member.id }),
    ).toBe("skipped");
    expect(await countEmailsTo(owner.email)).toBe(1);

    const other = await newAdmin();
    const [otherUser] = await db().select().from(users).where(eq(users.id, other.userId));
    await sendAdminOwnerAlert({ event: "staff_second_factor_reset", exceptUserId: admin.userId });
    expect((await latestEmailTo(otherUser?.email ?? "")).subject).toBe(
      "A shop team member's two-step verification was reset",
    );

    const [row] = (await outboxOf(admin)).filter((o) => o.jobName === "staff-second-factor-alert");
    const data = (row?.payload as { data: Parameters<typeof sendStaffSecondFactorAlert>[1] }).data;
    await sendStaffSecondFactorAlert(await jobScope(admin, "staff-second-factor-alert"), data);
    const to = alertRecipients()[0] ?? "";
    const alert = await latestEmailTo(to, { subject: "staff_second_factor_reset" });
    expect(alert.text).toContain(member.id);
    expect(alert.text).toContain(admin.userId);
    expect(alert.text).not.toContain(member.email);
  });
});

/** How the shop page says this person's link stands. */
async function stateFor(viewer: AdminScope, shopId: string, userId: string) {
  const facts = (await readAdminShopDetail(viewer, shopId)).resets?.find(
    (r) => r.userId === userId,
  );
  return facts?.link ? resetLinkState(facts.link, new Date()) : null;
}

async function jobScope(admin: AdminScope, jobName: string) {
  const row = (await outboxOf(admin)).find((o) => o.jobName === jobName);
  const scope = row && tenantScopeFromOutbox(row);
  if (!scope) throw new Error(`no ${jobName} row`);
  return scope;
}

describe("[P5-14] what the admin shop page is told", () => {
  it("the owner gets each active member's facts; support gets none", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    const colleague = await makeUser();
    await makeAdmin(colleague.id, "support");
    await makeStaff(shop.id, colleague.id, "staff");
    const elsewhere = await makeUser();
    await makeStaff(shop.id, elsewhere.id, "staff");
    await makeStaff((await makeShop()).id, elsewhere.id, "owner");
    const removed = await makeUser();
    await makeStaff(shop.id, removed.id, "staff", { active: false });
    await reset(admin, shop.id, member.id);
    const page = await readAdminShopDetail(admin, shop.id);
    const by = new Map(page.resets?.map((r) => [r.userId, r]));
    expect(by.size).toBe(4);
    const plain = { isAdmin: false, ownerElsewhere: false, otherShops: 0, link: null };
    expect(by.get(owner.id)).toEqual({ userId: owner.id, ...plain });
    expect(by.get(member.id)).toMatchObject({ link: { mailed: false } });
    expect(by.get(colleague.id)).toMatchObject({ isAdmin: true });
    expect(by.get(elsewhere.id)).toMatchObject({ ownerElsewhere: true, otherShops: 1 });
    expect((await readAdminShopDetail(await newAdmin("support"), shop.id)).resets).toBeNull();
  });
});

describe("[P5-14] the shop's Staff page and the open set-up link", () => {
  it("shows it by kind; the owner can cancel it but not re-send it; the queued-invite job leaves it alone", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    await reset(admin, shop.id, member.id);
    const row = await link(member.id);
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    expect((await readStaffPage(scope)).invites).toMatchObject([{ id: row.id, kind: "reenrol" }]);
    expect(
      (
        await errorOf(() =>
          resendInvite(scope, { inviteId: row.id, sessionId: undefined, ip: "local" }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    await sendQueuedInvite(scope, row.id);
    expect(await countEmailsTo(member.email)).toBe(0);
    expect((await link(member.id)).tokenHash).toBe(row.tokenHash);
    await revokeInvite(scope, { inviteId: row.id, ip: "local" });
    expect((await link(member.id)).revokedAt).not.toBeNull();
  });

  it("someone removed after a reset can be invited again: the leftover link is closed, not in the way", async () => {
    const admin = await newAdmin();
    const { shop, owner, member } = await team();
    await reset(admin, shop.id, member.id);
    const leftover = await link(member.id);
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, member.id)));
    const scope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const again = () =>
      inviteStaff(scope, {
        email: member.email,
        role: "staff",
        perAwardLimit: 100,
        canRevealPhone: false,
        sessionId: undefined,
        ip: "local",
      });
    const { inviteId } = await again();
    const rows = await db()
      .select()
      .from(staffInvites)
      .where(inArray(staffInvites.id, [leftover.id, inviteId]));
    expect(rows.find((r) => r.id === leftover.id)?.revokedAt).not.toBeNull();
    expect(rows.find((r) => r.id === inviteId)).toMatchObject({ kind: "join", revokedAt: null });
    const [audit] = await auditOf("staff.invite", inviteId);
    expect(audit?.meta).toMatchObject({ replacedReenrol: leftover.id, replacedExpired: null });
    // A real open invite still stands in the way.
    expect((await errorOf(again)).code).toBe("VALIDATION");
  });
});
