import { randomBytes } from "node:crypto";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type AdminTeamRole, adminTeamStepUp } from "@/lib/admin-team";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { inviteAllowsEnrolment } from "@/server/auth/invite-enrolment";
import { privilegedKind } from "@/server/auth/privileged";
import type { AuthSession } from "@/server/auth/session";
import {
  acceptInvite,
  acceptStaffInvite,
  readInvitePage,
  startInviteAccount,
} from "@/server/auth/staff-invite";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { type AdminScope, mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pgError } from "@/server/db/pg-error";
import {
  accountRecoveries,
  adminInvites,
  adminMembers,
  auditLogs,
  outbox,
  passkeys,
  passwordResets,
  sessions,
  twoFactors,
  users,
  verifications,
} from "@/server/db/schema";
import type * as EnvModule from "@/server/env";
import { isAppError } from "@/server/errors";
import type * as Email from "@/server/integrations/email";
import {
  sendAdminInviteMail,
  sendAdminOwnerAlert,
  sendAdminOwnerNotice,
  sendAdminTeamNotice,
} from "@/server/jobs/admin-team-mail";
import { HANDLERS } from "@/server/jobs/handlers";
import { JOBS } from "@/server/jobs/registry";
import { sweepStaffInvites } from "@/server/jobs/staff-invites-sweep";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import { readOtherOwnerEmails } from "@/server/repos/admin-team";
import { parseAdminAllowlist } from "@/server/security/admin-allowlist";
import { inviteTokenHash } from "@/server/security/invite-token";
import {
  ADMIN_TEAM_MESSAGES,
  adminTeamWriteError,
  changeAdminRole,
  inviteAdmin,
  readAdminTeamPage,
  removeAdmin,
  resendAdminInvite,
  resetAdminSecondFactor,
  revokeAdminInvite,
  teamStepUpTarget,
} from "@/server/services/admin-team";
import { inviteStaff } from "@/server/services/staff";
import { cookieHeaderFrom, TEST_PASSWORD, totpFromUri } from "../fixtures/auth";
import { fakeEmail, makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";
import { countEmailsTo, latestEmailTo } from "../support/mailpit";

/**
 * P2-15 step B (plan docs/phases/P2-15-plan.md §2, §11; design check findings H1, H2, M3, M4, M5, M7, M8, M9, L3, L4,
 * L6, L7): the 0086 walls (admin_invites guard, admin_members lockdown, the last-owner trigger under concurrent
 * demotions, the definer roles), the owner's services (invite, re-send, revoke, role, remove, second-factor reset,
 * each behind its own step-up), the mail jobs, the invitee's side (accept refusals, re-activation, re-enrolment,
 * the per-user lock, the page per kind, the C-123 enrolment gate) and the shared credential sweep.
 */

// The admin IP allowlist (C-24) for the accept tests: unset unless a test sets it.
const allow = vi.hoisted(() => ({ list: undefined as string | undefined }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return {
    ...actual,
    env: () => {
      const parsed = parseAdminAllowlist(allow.list);
      if (!parsed.ok) throw new Error(parsed.error);
      return { ...actual.env(), ADMIN_IP_ALLOWLIST: parsed.list };
    },
  };
});
// The mail provider, for "the send failed" (P5-14).
const hooks = vi.hoisted(() => ({ mailDown: false, mailDownFor: "" }));
vi.mock("@/server/integrations/email", async (importOriginal) => {
  const actual = await importOriginal<typeof Email>();
  return {
    ...actual,
    sendEmail: (...a: Parameters<typeof Email.sendEmail>) =>
      hooks.mailDown || a[0].to === hooks.mailDownFor
        ? Promise.reject(new Error("provider down"))
        : actual.sendEmail(...a),
  };
});
afterEach(() => {
  allow.list = undefined;
  hooks.mailDown = false;
  hooks.mailDownFor = "";
});

const IP = "local";
const SWEEP = systemScope("P2-15 tests: invite credential sweep");

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "THROWN";
  }
  return undefined;
}

async function errorOf(
  run: () => Promise<unknown>,
): Promise<{ code?: string; message?: string | undefined }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    const e = pgError(err);
    return { code: e.code ?? "THROWN", message: e.constraint };
  }
  return {};
}

async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}

const SESSIONS = new WeakMap<AdminScope, string>();
function sid(scope: AdminScope): string {
  let id = SESSIONS.get(scope);
  if (!id) {
    id = newId();
    SESSIONS.set(scope, id);
  }
  return id;
}

async function newAdmin(role: AdminTeamRole, name = "Ada Admin") {
  const user = await makeUser({ name });
  await makeAdmin(user.id, role);
  await withTotp(user.id);
  return { user, scope: mintAdminScope({ userId: user.id, role }) };
}

/** A grant for exactly this change (what the step-up action stores after a right code). */
const grant = (o: AdminScope, f: Parameters<typeof teamStepUpTarget>[0]) =>
  storeStepUpGrant({ sessionId: sid(o), userId: o.userId, ...teamStepUpTarget(f) });

/** Runs `fn` with `ownerIds` as the only active admin owners (the others turned support, then back). */
async function onlyOwners<T>(ownerIds: string[], fn: () => Promise<T>): Promise<T> {
  const others = (
    await db()
      .select({ id: adminMembers.userId })
      .from(adminMembers)
      .where(
        and(
          eq(adminMembers.role, "owner"),
          eq(adminMembers.active, true),
          sql`${adminMembers.userId} NOT IN (${sql.join(
            ownerIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        ),
      )
  ).map((r) => r.id);
  if (others.length > 0) {
    await db()
      .update(adminMembers)
      .set({ role: "support" })
      .where(inArray(adminMembers.userId, others));
  }
  try {
    return await fn();
  } finally {
    if (others.length > 0) {
      await db()
        .update(adminMembers)
        .set({ role: "owner" })
        .where(inArray(adminMembers.userId, others));
    }
  }
}

function fakeSession(
  u: { id: string; email: string; name?: string },
  over: { mfaVerified?: boolean; createdAt?: Date; id?: string } = {},
): AuthSession {
  return {
    user: { id: u.id, email: u.email, name: u.name ?? "Invitee", twoFactorEnabled: true },
    session: {
      id: over.id ?? newId(),
      createdAt: over.createdAt ?? new Date(),
      mfaVerified: over.mfaVerified ?? true,
    },
  } as unknown as AuthSession;
}

async function inviteRow(id: string) {
  const [row] = await db().select().from(adminInvites).where(eq(adminInvites.id, id));
  if (!row) throw new Error("no admin invite row");
  return row;
}

/** The alerts one admin's own changes queued: a job per other owner. */
const ownerAlertsBy = async (id: string) =>
  (await db().select().from(outbox).where(eq(outbox.scopeUserId, id)).orderBy(outbox.id))
    .filter((o) => o.jobName === "admin-owner-notice")
    .map((o) => (o.payload as { data: { event: string; ownerId: string } }).data);
const outboxFor = async (id: string) =>
  db()
    .select({ queue: outbox.queue, jobName: outbox.jobName, payload: outbox.payload })
    .from(outbox)
    .where(like(sql`${outbox.payload}::text`, `%${id}%`));

const auditFor = async (action: string, entityId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));

const sessionCount = async (userId: string) =>
  (await db().select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))).length;

async function addSession(userId: string, mfa = true): Promise<string> {
  const id = newId();
  await db()
    .insert(sessions)
    .values({
      id,
      userId,
      token: newId(),
      expiresAt: new Date(Date.now() + 3_600_000),
      mfaVerified: mfa,
    });
  return id;
}

/** Invites `email` (with the step-up) and mails it through the job; returns the token from the email. */
async function invite(
  owner: AdminScope,
  email: string,
  role: AdminTeamRole = "support",
): Promise<{ inviteId: string; token: string }> {
  await grant(owner, { action: "invite", email, role });
  const res = await inviteAdmin(owner, { email, role, sessionId: sid(owner), ip: IP });
  return { inviteId: res.inviteId, token: await mailedToken(owner, res.inviteId, email) };
}

async function mailedToken(owner: AdminScope, inviteId: string, email: string): Promise<string> {
  expect(await sendAdminInviteMail(owner, inviteId)).toBe("sent");
  const mail = await latestEmailTo(email);
  const token = /[?&]token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
  if (!token) throw new Error("no token in the admin invite email");
  return token;
}

describe("[P2-15] 0086 walls: admin_members, admin_invites, the definer roles", () => {
  it("L7: the web role can't add, delete, move or re-activate an admin row; an owner may change role and active", async () => {
    const { scope: owner } = await newAdmin("owner");
    const { user: target } = await newAdmin("support");
    const other = await makeUser();
    const run = (q: ReturnType<typeof sql>) => codeOf(() => withScope(owner, (x) => x.execute(q)));
    expect(
      await run(sql`INSERT INTO admin_members (user_id, role) VALUES (${other.id}, 'support')`),
    ).toBe("42501");
    expect(await run(sql`DELETE FROM admin_members WHERE user_id = ${target.id}`)).toBe("42501");
    expect(
      await run(sql`UPDATE admin_members SET user_id = ${other.id} WHERE user_id = ${target.id}`),
    ).toBe("42501");
    expect(
      await run(sql`UPDATE admin_members SET role = 'finance' WHERE user_id = ${target.id}`),
    ).toBe(undefined);
    expect(
      await run(sql`UPDATE admin_members SET active = false WHERE user_id = ${target.id}`),
    ).toBe(undefined);
    expect(
      await run(sql`UPDATE admin_members SET active = true WHERE user_id = ${target.id}`),
    ).toBe("42501");
    // A support admin's UPDATE reaches no row (RLS: owners only).
    const { user: s2, scope: support } = await newAdmin("support");
    await withScope(support, (x) =>
      x.execute(sql`UPDATE admin_members SET role = 'owner' WHERE user_id = ${s2.id}`),
    );
    const [still] = await db().select().from(adminMembers).where(eq(adminMembers.userId, s2.id));
    expect(still?.role).toBe("support");
  });

  it("M4/M8: only an owner reads or writes admin_invites; a web insert is a 72 h `join` for a non-admin, never a re-enrolment", async () => {
    const { scope: owner } = await newAdmin("owner");
    const { user: supportUser, scope: support } = await newAdmin("support");
    const { inviteId } = await invite(owner, fakeEmail("walls"));
    const count = async (scope: AdminScope) =>
      [
        ...(await withScope(scope, (q) =>
          q.execute(sql`SELECT id FROM admin_invites WHERE id = ${inviteId}`),
        )),
      ].length;
    expect(await count(owner)).toBe(1);
    expect(await count(support)).toBe(0);
    const ins = (cols: ReturnType<typeof sql>) =>
      codeOf(() => withScope(owner, (q) => q.execute(cols)));
    const hash = () => inviteTokenHash(newId());
    const base = (email: string, over: ReturnType<typeof sql>) =>
      sql`INSERT INTO admin_invites (id, email, role, kind, target_user_id, token_hash, expires_at, invited_by)
          VALUES (${newId()}, ${email}, 'support', ${over}, ${hash()}, now() + interval '72 hours', ${owner.userId})`;
    expect(await ins(base(fakeEmail("reenrol"), sql`'reenrol', ${supportUser.id}::uuid`))).toBe(
      "42501",
    );
    expect(await ins(base(fakeEmail("target"), sql`'join', ${supportUser.id}::uuid`))).toBe(
      "42501",
    );
    // An active admin's address: refused by the database, whatever the service says.
    expect(
      await errorOf(() =>
        withScope(owner, (q) => q.execute(base(supportUser.email, sql`'join', NULL`))),
      ),
    ).toEqual({ code: "23514", message: "admin_invites_already_admin" });
    // Not exactly 72 h, or a server column set: refused.
    expect(
      await ins(
        sql`INSERT INTO admin_invites (id, email, role, token_hash, expires_at, invited_by)
            VALUES (${newId()}, ${fakeEmail("life")}, 'support', ${hash()}, now() + interval '96 hours', ${owner.userId})`,
      ),
    ).toBe("42501");
    expect(
      await ins(
        sql`INSERT INTO admin_invites (id, email, role, token_hash, expires_at, invited_by, accepted_at)
            VALUES (${newId()}, ${fakeEmail("acc")}, 'support', ${hash()}, now() + interval '72 hours', ${owner.userId}, now())`,
      ),
    ).toBe("42501");
    expect(await ins(sql`UPDATE admin_invites SET role = 'owner' WHERE id = ${inviteId}`)).toBe(
      "42501",
    );
    expect(await ins(sql`DELETE FROM admin_invites WHERE id = ${inviteId}`)).toBe("42501");
    expect(
      await codeOf(() =>
        withScope(owner, (q) =>
          q.execute(
            sql`SELECT * FROM admin_invite_accept(${hash()}, ${owner.userId}::uuid, ${newId()}::uuid, true)`,
          ),
        ),
      ),
    ).toBe("42501");
  });

  it("H2: both definer roles are NOLOGIN; the reset belongs to its own role, runs with a pinned search_path, moz_app only", async () => {
    const roles = await db().execute<{
      rolname: string;
      rolcanlogin: boolean;
      rolbypassrls: boolean;
    }>(
      sql`SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles
           WHERE rolname IN ('moz_admin_team', 'moz_admin_2fa_reset') ORDER BY rolname`,
    );
    expect([...roles]).toEqual([
      { rolname: "moz_admin_2fa_reset", rolcanlogin: false, rolbypassrls: false },
      { rolname: "moz_admin_team", rolcanlogin: false, rolbypassrls: false },
    ]);
    const [fn] = await db().execute<{
      owner: string;
      secdef: boolean;
      config: string[];
      app: boolean;
      auth: boolean;
      worker: boolean;
      public_exec: boolean;
    }>(sql`
      SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef, p.proconfig AS config,
             has_function_privilege('moz_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('moz_auth', p.oid, 'EXECUTE') AS auth,
             has_function_privilege('moz_worker', p.oid, 'EXECUTE') AS worker,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
        FROM pg_proc p WHERE p.proname = 'admin_reset_second_factor'`);
    expect(fn).toEqual({
      owner: "moz_admin_2fa_reset",
      secdef: true,
      config: ["search_path=pg_catalog, public, pg_temp"],
      app: true,
      auth: false,
      worker: false,
      public_exec: false,
    });
    // moz_admin_2fa_reset holds no table privilege beyond the columns its policies need: no INSERT on users, no
    // UPDATE beyond two_factor_enabled, nothing on audit_logs.
    const [priv] = await db().execute<{
      ins_users: boolean;
      upd_email: boolean;
      audit: boolean;
    }>(sql`
      SELECT has_table_privilege('moz_admin_2fa_reset', 'users', 'INSERT') AS ins_users,
             has_column_privilege('moz_admin_2fa_reset', 'users', 'email', 'UPDATE') AS upd_email,
             has_table_privilege('moz_admin_2fa_reset', 'audit_logs', 'SELECT') AS audit`);
    expect(priv).toEqual({ ins_users: false, upd_email: false, audit: false });
  });
});

describe("[P2-15] H1: the platform always keeps an active admin owner", () => {
  it("demoting, removing or deleting the last owner is refused (service message, direct moz_app UPDATE, owner connection)", async () => {
    const { user, scope: owner } = await newAdmin("owner");
    await onlyOwners([user.id], async () => {
      await grant(owner, { action: "role", userId: user.id, role: "support" });
      expect(
        await errorOf(() =>
          changeAdminRole(owner, {
            userId: user.id,
            role: "support",
            sessionId: sid(owner),
            ip: IP,
          }),
        ),
      ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.lastOwner });
      await grant(owner, { action: "remove", userId: user.id });
      expect(
        await errorOf(() => removeAdmin(owner, { userId: user.id, sessionId: sid(owner), ip: IP })),
      ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.lastOwner });
      expect(
        await errorOf(() =>
          withScope(owner, (q) =>
            q.execute(sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${user.id}`),
          ),
        ),
      ).toEqual({ code: "23514", message: "admin_members_last_owner" });
      expect(
        await codeOf(() => db().delete(adminMembers).where(eq(adminMembers.userId, user.id))),
      ).toBe("23514");
    });
    const [row] = await db().select().from(adminMembers).where(eq(adminMembers.userId, user.id));
    expect(row).toMatchObject({ role: "owner", active: true });
  });

  it.each([
    ["read committed", "23514"],
    ["repeatable read", "40001"],
  ] as const)(
    "two owners demoting each other at once under %s: exactly one commits, the other gets %s",
    async (isolationLevel, refused) => {
      const a = await newAdmin("owner", "Owner A");
      const b = await newAdmin("owner", "Owner B");
      await onlyOwners([a.user.id, b.user.id], async () => {
        // Both take their snapshot before either writes (a barrier), so the second really is concurrent.
        let ready = 0;
        let go: () => void = () => undefined;
        const both = new Promise<void>((r) => {
          go = r;
        });
        const demote = (userId: string, waitMs: number) =>
          db().transaction(
            async (tx) => {
              await tx.execute(sql`SELECT count(*) FROM admin_members`);
              ready += 1;
              if (ready === 2) go();
              await both;
              await tx.execute(
                sql`UPDATE admin_members SET role = 'support' WHERE user_id = ${userId}`,
              );
              await new Promise((r) => setTimeout(r, waitMs));
            },
            { isolationLevel },
          );
        const results = await Promise.allSettled([demote(a.user.id, 300), demote(b.user.id, 0)]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect((failed.reason as { cause?: { code?: string } }).cause?.code).toBe(refused);
        const owners = await db()
          .select({ id: adminMembers.userId })
          .from(adminMembers)
          .where(
            and(
              inArray(adminMembers.userId, [a.user.id, b.user.id]),
              eq(adminMembers.role, "owner"),
            ),
          );
        expect(owners).toHaveLength(1);
        // Put the demoted one back so the restore leaves two owners as before.
        await db()
          .update(adminMembers)
          .set({ role: "owner" })
          .where(inArray(adminMembers.userId, [a.user.id, b.user.id]));
      });
    },
  );

  it("two owners' services demoting each other: one saves, the other is no longer an owner; 40001 / 40P01 read as 'try again'", async () => {
    const a = await newAdmin("owner", "Owner A");
    const b = await newAdmin("owner", "Owner B");
    await onlyOwners([a.user.id, b.user.id], async () => {
      await grant(a.scope, { action: "role", userId: b.user.id, role: "support" });
      await grant(b.scope, { action: "role", userId: a.user.id, role: "support" });
      const results = await Promise.allSettled([
        changeAdminRole(a.scope, {
          userId: b.user.id,
          role: "support",
          sessionId: sid(a.scope),
          ip: IP,
        }),
        changeAdminRole(b.scope, {
          userId: a.user.id,
          role: "support",
          sessionId: sid(b.scope),
          ip: IP,
        }),
      ]);
      // The team lock queues them: the second runs once the first committed, by which time its caller is no
      // longer an owner, so RLS shows it no team row to change. Never two demotions, never a deadlock.
      const outcomes = await Promise.all(
        results.map(async (r) =>
          r.status === "fulfilled"
            ? "saved"
            : (await errorOf(() => Promise.reject(r.reason as Error))).code,
        ),
      );
      expect(outcomes.sort(), JSON.stringify(results)).toEqual(["NOT_FOUND", "saved"]);
      const owners = await db()
        .select({ id: adminMembers.userId })
        .from(adminMembers)
        .where(
          and(inArray(adminMembers.userId, [a.user.id, b.user.id]), eq(adminMembers.role, "owner")),
        );
      expect(owners).toHaveLength(1);
      await db()
        .update(adminMembers)
        .set({ role: "owner" })
        .where(inArray(adminMembers.userId, [a.user.id, b.user.id]));
    });
    for (const code of ["40001", "40P01"]) {
      expect(
        await errorOf(async () =>
          adminTeamWriteError(Object.assign(new Error("x"), { cause: { code } })),
        ),
      ).toEqual({ code: "CONFLICT", message: ADMIN_TEAM_MESSAGES.busy });
    }
  });
});

describe("[P2-15] owner: invite, re-send, revoke (M3, M4, M8, M9)", () => {
  it("stores only the hash, queues the mail, the job mails a fresh link; audits without the address; expires in 72 h", async () => {
    const { scope: owner } = await newAdmin("owner", "Sam Owner");
    const email = fakeEmail("invite");
    await grant(owner, { action: "invite", email, role: "finance" });
    const before = Date.now();
    const res = await inviteAdmin(owner, { email, role: "finance", sessionId: sid(owner), ip: IP });
    expect(res.emailQueued).toBe(true);
    const row = await inviteRow(res.inviteId);
    expect(row).toMatchObject({
      email,
      role: "finance",
      kind: "join",
      invitedBy: owner.userId,
      sendCount: 1,
    });
    const life = row.expiresAt.getTime() - before;
    expect(Math.abs(life - 72 * 3_600_000)).toBeLessThan(60_000);
    expect(await outboxFor(res.inviteId)).toEqual([
      expect.objectContaining({ queue: "email", jobName: "admin-invite" }),
    ]);
    const token = await mailedToken(owner, res.inviteId, email);
    const mail = await latestEmailTo(email);
    expect(mail.text).toContain("Sam invited you");
    const after = await inviteRow(res.inviteId);
    expect(after.tokenHash).toBe(inviteTokenHash(token));
    expect(after.tokenHash).not.toBe(row.tokenHash);
    const entries = await auditFor("admin.invite", res.inviteId);
    expect(entries.map((e) => e.meta)).toEqual([
      { role: "finance", kind: "join", replacedExpired: null },
    ]);
    expect(JSON.stringify(entries)).not.toContain(email);
    // Page read: owner only, audited.
    const page = await readAdminTeamPage(owner);
    expect(page.invites.map((i) => i.id)).toContain(res.inviteId);
    expect(
      await codeOf(() =>
        readAdminTeamPage(mintAdminScope({ userId: owner.userId, role: "support" })),
      ),
    ).toBe("FORBIDDEN");
  });

  it("M3: every change needs its own step-up for its exact target; without one nothing is kept", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("stepup");
    expect(
      await codeOf(() =>
        inviteAdmin(owner, { email, role: "owner", sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    // A grant to invite this address as support can't invite it as an owner, nor another address.
    await grant(owner, { action: "invite", email, role: "support" });
    expect(
      await codeOf(() =>
        inviteAdmin(owner, { email, role: "owner", sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    expect(
      await codeOf(() =>
        inviteAdmin(owner, {
          email: fakeEmail("other"),
          role: "support",
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toBe("MFA_REQUIRED");
    const rows = await db().select().from(adminInvites).where(eq(adminInvites.email, email));
    expect(rows).toHaveLength(0);
    // A role grant for finance can't make them support; a removal grant can't reset their second factor.
    const { user: t } = await newAdmin("moderator");
    await grant(owner, { action: "role", userId: t.id, role: "finance" });
    expect(
      await codeOf(() =>
        changeAdminRole(owner, { userId: t.id, role: "support", sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    await grant(owner, { action: "remove", userId: t.id });
    expect(
      await codeOf(() =>
        resetAdminSecondFactor(owner, { userId: t.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    const [member] = await db().select().from(adminMembers).where(eq(adminMembers.userId, t.id));
    expect(member).toMatchObject({ role: "moderator", active: true });
    // Each purpose and target is distinct (the pure builder).
    const keys = [
      adminTeamStepUp({ action: "invite", emailKey: "k", role: "support" }),
      adminTeamStepUp({ action: "invite", emailKey: "k", role: "owner" }),
      adminTeamStepUp({ action: "resend", inviteId: t.id }),
      adminTeamStepUp({ action: "role", userId: t.id, role: "support" }),
      adminTeamStepUp({ action: "remove", userId: t.id }),
      adminTeamStepUp({ action: "reset", userId: t.id }),
    ].map((k) => `${k.purpose}|${k.teamTarget}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("M4: an active admin or an open invite gets a friendly refusal; an expired invite is replaced; inviting an owner alerts the other owners", async () => {
    const { scope: owner } = await newAdmin("owner");
    const { user: admin } = await newAdmin("support");
    await grant(owner, { action: "invite", email: admin.email, role: "support" });
    expect(
      await errorOf(() =>
        inviteAdmin(owner, { email: admin.email, role: "support", sessionId: sid(owner), ip: IP }),
      ),
    ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.alreadyAdmin });
    const email = fakeEmail("twice");
    const first = await invite(owner, email);
    await grant(owner, { action: "invite", email, role: "support" });
    expect(
      await errorOf(() =>
        inviteAdmin(owner, { email, role: "support", sessionId: sid(owner), ip: IP }),
      ),
    ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.alreadyInvited });
    await db()
      .update(adminInvites)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(adminInvites.id, first.inviteId));
    await grant(owner, { action: "invite", email, role: "owner" });
    const second = await inviteAdmin(owner, {
      email,
      role: "owner",
      sessionId: sid(owner),
      ip: IP,
    });
    expect((await inviteRow(first.inviteId)).revokedAt).not.toBeNull();
    const alerts = await ownerAlertsBy(owner.userId);
    expect(new Set(alerts.map((a) => a.event))).toEqual(new Set(["owner_invited"]));
    expect(alerts.map((a) => a.ownerId)).not.toContain(owner.userId);
    expect(second.inviteId).not.toBe(first.inviteId);
    // A job the release before queued mails every other active owner, never the inviter.
    const other = await newAdmin("owner", "Other Owner");
    const sent = await sendAdminOwnerAlert({ event: "owner_invited", exceptUserId: owner.userId });
    expect(sent).toBeGreaterThanOrEqual(1);
    expect((await latestEmailTo(other.user.email)).subject).toBe(
      "A new admin owner was invited to Moz Rewards",
    );
  });

  it("re-send kills the old link and restarts the 72 h; revoke closes it; a support admin can't do either", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("resend");
    const { inviteId, token } = await invite(owner, email);
    await db()
      .update(adminInvites)
      .set({ expiresAt: new Date(Date.now() + 3_600_000) })
      .where(eq(adminInvites.id, inviteId));
    expect(
      await codeOf(() => resendAdminInvite(owner, { inviteId, sessionId: sid(owner), ip: IP })),
    ).toBe("MFA_REQUIRED");
    await grant(owner, { action: "resend", inviteId });
    const before = Date.now();
    await resendAdminInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    const row = await inviteRow(inviteId);
    expect(row.tokenHash).not.toBe(inviteTokenHash(token));
    expect(Math.abs(row.expiresAt.getTime() - before - 72 * 3_600_000)).toBeLessThan(60_000);
    const u = await makeUser({ email });
    await withTotp(u.id);
    expect(await codeOf(() => acceptInvite({ token, session: fakeSession(u), ip: IP }))).toBe(
      "NOT_FOUND",
    );
    const fresh = await mailedToken(owner, inviteId, email);
    const support = mintAdminScope({
      userId: (await newAdmin("support")).user.id,
      role: "support",
    });
    expect(await codeOf(() => revokeAdminInvite(support, { inviteId, ip: IP }))).toBe("FORBIDDEN");
    await revokeAdminInvite(owner, { inviteId, ip: IP });
    expect(await codeOf(() => revokeAdminInvite(owner, { inviteId, ip: IP }))).toBe("NOT_FOUND");
    expect(
      await codeOf(() => acceptInvite({ token: fresh, session: fakeSession(u), ip: IP })),
    ).toBe("NOT_FOUND");
    expect(await sendAdminInviteMail(owner, inviteId)).toBe("skipped");
    expect((await auditFor("admin.invite_revoked", inviteId)).length).toBe(1);
  });
});

describe("[P5-14] W3: admin invites while the site is private", () => {
  it("an invited admin who isn't on the allow list gets the mail and an account", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    vi.stubEnv("ACCESS_ALLOWLIST", "nobody@test.moz.invalid");
    onTestFinished(() => void vi.unstubAllEnvs());
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("w3-admin");
    const { token } = await invite(owner, email);
    expect(
      await startInviteAccount({
        token,
        name: "Enid",
        password: TEST_PASSWORD,
        session: null,
        ip: IP,
      }),
    ).toEqual({ next: "sign-in", email });
  });
});

describe("[P5-14] an admin invite is recorded as emailed only once the provider took the mail", () => {
  it("the provider fails: the new link is on record, the mail isn't; the retry that gets through records it", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("mail-down");
    const { inviteId } = await invite(owner, email);
    const sentBefore = (await auditFor("admin.invite_sent", inviteId)).length;
    const madeBefore = (await auditFor("admin.invite_link_made", inviteId)).length;
    expect([sentBefore, madeBefore]).toEqual([1, 1]);
    hooks.mailDown = true;
    await expect(sendAdminInviteMail(owner, inviteId)).rejects.toThrow("provider down");
    hooks.mailDown = false;
    expect(await auditFor("admin.invite_sent", inviteId)).toHaveLength(1);
    expect(await auditFor("admin.invite_link_made", inviteId)).toHaveLength(2);
    expect(await sendAdminInviteMail(owner, inviteId)).toBe("sent");
    const sent = await auditFor("admin.invite_sent", inviteId);
    expect(sent).toHaveLength(2);
    expect(sent.every((r) => r.actorId === owner.userId)).toBe(true);
    const { sendCount } = await inviteRow(inviteId);
    expect(sent.map((r) => r.meta)).toContainEqual({ kind: "join", sendCount });
  });
});

describe("[P2-15] owner: role, removal, second-factor reset (M7, M9, H2)", () => {
  it("M7/M9: a role change ends the target's sessions and mails them; demoting an owner revokes the invites they sent", async () => {
    const { scope: owner } = await newAdmin("owner");
    const target = await newAdmin("owner", "Tara Target");
    const sent = await invite(target.scope, fakeEmail("sent-by-target"));
    await addSession(target.user.id);
    await grant(owner, { action: "role", userId: target.user.id, role: "finance" });
    const res = await changeAdminRole(owner, {
      userId: target.user.id,
      role: "finance",
      sessionId: sid(owner),
      ip: IP,
    });
    expect(res).toEqual({ saved: true, signedOut: false });
    expect(await sessionCount(target.user.id)).toBe(0);
    expect((await inviteRow(sent.inviteId)).revokedAt).not.toBeNull();
    const [entry] = await auditFor("admin.role_changed", target.user.id);
    expect(entry?.meta).toEqual({ from: "owner", to: "finance", revokedInvites: 1 });
    const notices = (await outboxFor(target.user.id)).filter(
      (o) => o.jobName === "admin-team-notice",
    );
    expect(notices).toHaveLength(1);
    const told = await ownerAlertsBy(owner.userId);
    expect(new Set(told.map((a) => a.event))).toEqual(new Set(["owner_demoted"]));
    expect(told.map((a) => a.ownerId)).not.toContain(target.user.id);
    await sendAdminTeamNotice({ userId: target.user.id, notice: "role-changed", role: "finance" });
    expect((await latestEmailTo(target.user.email)).subject).toBe(
      "Your Moz Rewards admin role has changed",
    );
    await grant(owner, { action: "role", userId: target.user.id, role: "finance" });
    expect(
      await errorOf(() =>
        changeAdminRole(owner, {
          userId: target.user.id,
          role: "finance",
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.sameRole });
  });

  it("L-3: making an admin an owner alerts the other owners, not the two people it is about; other roles alert nobody", async () => {
    const { user: me, scope: owner } = await newAdmin("owner");
    const watcher = await newAdmin("owner", "Wendy Watcher");
    const target = await newAdmin("support", "Pia Promoted");
    const change = async (role: AdminTeamRole) => {
      await grant(owner, { action: "role", userId: target.user.id, role });
      await changeAdminRole(owner, {
        userId: target.user.id,
        role,
        sessionId: sid(owner),
        ip: IP,
      });
    };
    await onlyOwners([me.id, watcher.user.id], async () => {
      await change("finance");
      expect(await ownerAlertsBy(owner.userId)).toEqual([]);
      await change("owner");
    });
    const alerts = await ownerAlertsBy(owner.userId);
    expect(alerts).toEqual([{ event: "owner_promoted", ownerId: watcher.user.id }]);
    // The worker's side: the stored payload is readable, and its handler mails the owner it isn't about.
    const payload = JOBS.email["admin-owner-notice"].schema.parse(alerts[0]);
    const job = {} as Parameters<(typeof HANDLERS.email)["admin-owner-notice"]>[1];
    await HANDLERS.email["admin-owner-notice"](payload, job, { scope: owner });
    const subject = "An admin was made an owner of Moz Rewards";
    expect((await latestEmailTo(watcher.user.email)).subject).toBe(subject);
    const read = systemScope("P2-15 tests: who the owner alert goes to");
    const others = await readOtherOwnerEmails(read, [owner.userId, target.user.id]);
    expect(others).toContain(watcher.user.email);
    expect(others).not.toContain(target.user.email);
    expect(others).not.toContain(me.email);
    // A name of its own: the release before would dead-letter an event it can't read.
    expect(
      JOBS.email["admin-owner-alert"].schema.safeParse({
        event: "owner_promoted",
        exceptUserId: owner.userId,
      }).success,
    ).toBe(false);
  });

  it("[P5-14] the alerts the release before queued, one job for all the owners, still have a handler that mails them", async () => {
    const actor = await newAdmin("owner");
    const watcher = await newAdmin("owner", "Wendy Watcher");
    const target = await newAdmin("owner", "Tom Target");
    const by = { exceptUserId: actor.user.id };
    const { email } = JOBS;
    const run = { scope: actor.scope };
    const told = async () => (await latestEmailTo(watcher.user.email)).subject;
    await onlyOwners([actor.user.id, watcher.user.id, target.user.id], async () => {
      await HANDLERS.email["admin-owner-changed"](
        email["admin-owner-changed"].schema.parse({
          ...by,
          change: "owner_promoted",
          userId: target.user.id,
        }),
        {} as never,
        run,
      );
      expect(await told()).toBe("An admin was made an owner of Moz Rewards");
      expect(await countEmailsTo(target.user.email)).toBe(0);
      await HANDLERS.email["staff-second-factor-owner-alert"](
        email["staff-second-factor-owner-alert"].schema.parse(by),
        {} as never,
        run,
      );
      expect(await told()).toBe("A shop team member's two-step verification was reset");
      await HANDLERS.email["admin-owner-alert"](
        email["admin-owner-alert"].schema.parse({ ...by, event: "second_factor_reset" }),
        {} as never,
        run,
      );
      expect(await told()).toBe("An admin's two-step verification was reset");
    });
    expect(await countEmailsTo(actor.user.email)).toBe(0);
  });

  it("[W6] one owner's failing address doesn't keep the alert from the owners after it; the job still fails", async () => {
    const { scope: owner } = await newAdmin("owner");
    const a = await newAdmin("owner", "Alex Alert");
    const b = await newAdmin("owner", "Bo Alert");
    await onlyOwners([owner.userId, a.user.id, b.user.id], async () => {
      const read = systemScope("W6 tests: the order the owners are mailed in");
      const [first, second, ...rest] = await readOtherOwnerEmails(read, [owner.userId]);
      expect(rest).toEqual([]);
      // Always the same order (by account ID), on every retry.
      const byId = [a.user, b.user].sort((x, y) => (x.id < y.id ? -1 : 1)).map((u) => u.email);
      expect([first, second]).toEqual(byId);
      if (!first || !second) throw new Error("two other owners expected");
      hooks.mailDownFor = first;
      await expect(
        sendAdminOwnerAlert({ event: "owner_invited", exceptUserId: owner.userId }),
      ).rejects.toThrow("provider down");
      expect((await latestEmailTo(second)).subject).toBe(
        "A new admin owner was invited to Moz Rewards",
      );
    });
  });

  it("[P5-14] the owners told are those of the moment of the change: one removed right after it still hears of it", async () => {
    const { scope: owner } = await newAdmin("owner");
    const a = await newAdmin("owner", "Alex Alert");
    const b = await newAdmin("owner", "Bo Alert");
    const email = fakeEmail("told-owner");
    await onlyOwners([owner.userId, a.user.id, b.user.id], async () => {
      await grant(owner, { action: "invite", email, role: "owner" });
      await inviteAdmin(owner, { email, role: "owner", sessionId: sid(owner), ip: IP });
      const jobs = await ownerAlertsBy(owner.userId);
      // One job per owner, ids only: an address that fails holds up, and repeats, nobody else's.
      expect(jobs).toEqual(
        [a.user.id, b.user.id].sort().map((ownerId) => ({ event: "owner_invited", ownerId })),
      );
      await db()
        .update(adminMembers)
        .set({ active: false })
        .where(eq(adminMembers.userId, a.user.id));
      hooks.mailDownFor = b.user.email;
      const sent = await Promise.allSettled(jobs.map((j) => sendAdminOwnerNotice(j as never)));
      expect(sent.map((s) => s.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect((await latestEmailTo(a.user.email)).subject).toBe(
        "A new admin owner was invited to Moz Rewards",
      );
    });
  });

  it("[P5-14] an owner whose account was erased since gets nothing", async () => {
    const gone = await newAdmin("owner", "Gwen Gone");
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, gone.user.id));
    expect(await sendAdminOwnerNotice({ event: "owner_invited", ownerId: gone.user.id })).toBe(
      "skipped",
    );
    expect(await countEmailsTo(gone.user.email)).toBe(0);
  });

  it("[P5-14] a change with no other owner to tell is logged when it is made, without an address", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("nobody-told");
    await onlyOwners([owner.userId], async () => {
      const warn = vi.spyOn(log(), "warn");
      await grant(owner, { action: "invite", email, role: "owner" });
      await inviteAdmin(owner, { email, role: "owner", sessionId: sid(owner), ip: IP });
      expect(await ownerAlertsBy(owner.userId)).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        { event: "owner_invited" },
        "admin owner alert: no other active owner to tell",
      );
    });
  });

  it("[W6] an alert with nobody else to tell is logged, without an address", async () => {
    const { scope: owner } = await newAdmin("owner");
    await onlyOwners([owner.userId], async () => {
      const warn = vi.spyOn(log(), "warn");
      expect(
        await sendAdminOwnerAlert({ event: "owner_invited", exceptUserId: owner.userId }),
      ).toBe(0);
      expect(warn).toHaveBeenCalledWith(
        { event: "owner_invited" },
        "admin owner alert: no other active owner to tell",
      );
    });
  });

  it("M7: removal ends sessions, revokes the invites they sent, cancels the recoveries they opened, mails them; no way back but a new invite", async () => {
    const { scope: owner } = await newAdmin("owner");
    const target = await newAdmin("owner", "Rory Removed");
    const sent = await invite(target.scope, fakeEmail("sent-by-removed"));
    const customer = await makeUser({ password: null });
    const recoveryId = newId();
    await db().transaction(async (tx) => {
      // Written as the definer would (the guard wants the opener's scope), the P2-13 tests' way.
      await tx.execute(
        sql`ALTER TABLE account_recoveries DISABLE TRIGGER account_recoveries_guard`,
      );
      await tx.insert(accountRecoveries).values({
        id: recoveryId,
        userId: customer.id,
        newEmail: fakeEmail("recovery-new"),
        newEmailKey: randomBytes(16).toString("base64url").slice(0, 22),
        newEmailMasked: "r***@example.com",
        openedBy: target.user.id,
      });
      await tx.execute(sql`ALTER TABLE account_recoveries ENABLE TRIGGER account_recoveries_guard`);
    });
    await addSession(target.user.id);
    expect(
      await codeOf(() =>
        removeAdmin(owner, { userId: target.user.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    await grant(owner, { action: "remove", userId: target.user.id });
    expect(
      await removeAdmin(owner, { userId: target.user.id, sessionId: sid(owner), ip: IP }),
    ).toEqual({ removed: true, signedOut: false });
    expect(await sessionCount(target.user.id)).toBe(0);
    const [member] = await db()
      .select()
      .from(adminMembers)
      .where(eq(adminMembers.userId, target.user.id));
    expect(member?.active).toBe(false);
    expect((await inviteRow(sent.inviteId)).revokedAt).not.toBeNull();
    const [rec] = await db()
      .select()
      .from(accountRecoveries)
      .where(eq(accountRecoveries.id, recoveryId));
    expect(rec?.status).toBe("cancelled");
    const [cancelled] = await auditFor("recovery.cancelled", customer.id);
    expect(cancelled?.meta).toEqual({ recoveryId, reason: "opener_removed" });
    const [removed] = await auditFor("admin.removed", target.user.id);
    expect(removed?.meta).toEqual({ role: "owner", revokedInvites: 1, cancelledRecoveries: 1 });
    const told = await ownerAlertsBy(owner.userId);
    expect(new Set(told.map((a) => a.event))).toEqual(new Set(["owner_removed"]));
    expect(told.map((a) => a.ownerId)).not.toContain(target.user.id);
    await sendAdminTeamNotice({ userId: target.user.id, notice: "removed" });
    expect((await latestEmailTo(target.user.email)).subject).toBe(
      "You've been removed from the Moz Rewards admin team",
    );
    await grant(owner, { action: "role", userId: target.user.id, role: "support" });
    expect(
      await errorOf(() =>
        changeAdminRole(owner, {
          userId: target.user.id,
          role: "support",
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.removed });
  });

  it("H2/M9: a reset clears TOTP, passkeys, trust-device records and sessions, replaces the re-enrolment invite (24 h) and alerts the owners", async () => {
    const { scope: owner } = await newAdmin("owner");
    const target = await newAdmin("moderator", "Rhea Reset");
    await db().insert(passkeys).values({
      publicKey: "pk",
      userId: target.user.id,
      credentialID: newId(),
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    const trustId = `trust-device-${newId()}`;
    const otherVerification = `sign-in-${newId()}`;
    await db()
      .insert(verifications)
      .values([
        {
          identifier: trustId,
          value: target.user.id,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          identifier: otherVerification,
          value: target.user.id,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      ]);
    await addSession(target.user.id);
    await grant(owner, { action: "reset", userId: target.user.id });
    const before = Date.now();
    const first = await resetAdminSecondFactor(owner, {
      userId: target.user.id,
      sessionId: sid(owner),
      ip: IP,
    });
    expect(
      await db().select().from(twoFactors).where(eq(twoFactors.userId, target.user.id)),
    ).toHaveLength(0);
    expect(
      await db().select().from(passkeys).where(eq(passkeys.userId, target.user.id)),
    ).toHaveLength(0);
    const left = await db()
      .select({ identifier: verifications.identifier })
      .from(verifications)
      .where(inArray(verifications.identifier, [trustId, otherVerification]));
    expect(left).toEqual([{ identifier: otherVerification }]);
    expect(await sessionCount(target.user.id)).toBe(0);
    const [u] = await db().select().from(users).where(eq(users.id, target.user.id));
    expect(u?.twoFactorEnabled).toBe(false);
    const invite1 = await inviteRow(first.inviteId);
    expect(invite1).toMatchObject({
      kind: "reenrol",
      targetUserId: target.user.id,
      role: "moderator",
    });
    expect(Math.abs(invite1.expiresAt.getTime() - before - 24 * 3_600_000)).toBeLessThan(60_000);
    const jobs = (await outboxFor(first.inviteId)).map((o) => o.jobName);
    expect(jobs).toEqual(["admin-invite"]);
    expect(new Set((await ownerAlertsBy(owner.userId)).map((a) => a.event))).toEqual(
      new Set(["second_factor_reset"]),
    );
    // The re-enrolment mail carries its own link.
    const token = await mailedToken(owner, first.inviteId, target.user.email);
    expect((await latestEmailTo(target.user.email)).subject).toBe(
      "Set up two-step verification for Moz Rewards again",
    );
    expect(token).toHaveLength(43);
    // A second reset revokes the first re-enrolment invite.
    await grant(owner, { action: "reset", userId: target.user.id });
    const second = await resetAdminSecondFactor(owner, {
      userId: target.user.id,
      sessionId: sid(owner),
      ip: IP,
    });
    expect((await inviteRow(first.inviteId)).revokedAt).not.toBeNull();
    const [audit2] = await auditFor("admin.second_factor_reset", target.user.id).then((rows) =>
      rows.filter((r) => (r.meta as { inviteId?: string }).inviteId === second.inviteId),
    );
    expect(audit2?.meta).toEqual({ inviteId: second.inviteId, revokedInvites: 1 });
  });

  it("[P5-14] a refused reset is on record with its reason, and changes nothing", async () => {
    const { user: me, scope: owner } = await newAdmin("owner");
    const target = await newAdmin("support");
    await db()
      .insert(passwordResets)
      .values({
        id: newId(),
        userId: target.user.id,
        channel: "self",
        tokenHash: inviteTokenHash(newId()),
        expiresAt: new Date(),
        usedAt: new Date(),
        factorConfirmed: true,
      });
    const plain = await makeUser();
    for (const [userId, message, reason] of [
      [target.user.id, ADMIN_TEAM_MESSAGES.resetAfterPassword, "password_reset"],
      [plain.id, ADMIN_TEAM_MESSAGES.notAdmin, "not_admin"],
    ] as const) {
      await grant(owner, { action: "reset", userId });
      const err = await errorOf(() =>
        resetAdminSecondFactor(owner, { userId, sessionId: sid(owner), ip: IP }),
      );
      expect(err.message).toBe(message);
      const rows = await auditFor("admin.second_factor_reset_refused", userId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorId: me.id, entity: "admin_member", meta: { reason } });
      expect(await auditFor("admin.second_factor_reset", userId)).toHaveLength(0);
    }
    expect(
      await db().select().from(twoFactors).where(eq(twoFactors.userId, target.user.id)),
    ).toHaveLength(1);
  });

  it("H2: the reset is refused for yourself, for a user who isn't an admin, for a removed admin, and for a non-owner", async () => {
    const { user: me, scope: owner } = await newAdmin("owner");
    expect(
      await errorOf(() =>
        resetAdminSecondFactor(owner, { userId: me.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toEqual({ code: "VALIDATION", message: ADMIN_TEAM_MESSAGES.resetSelf });
    // The definer refuses it too, even past the service.
    const [self] = await withScope(owner, (q) =>
      q.execute<{ status: string }>(
        sql`SELECT status FROM admin_reset_second_factor(${me.id}::uuid, ${newId()}::uuid, ${inviteTokenHash(newId())})`,
      ),
    );
    expect(self?.status).toBe("self");
    const plain = await makeUser();
    await grant(owner, { action: "reset", userId: plain.id });
    expect(
      await codeOf(() =>
        resetAdminSecondFactor(owner, { userId: plain.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("NOT_FOUND");
    const gone = await newAdmin("support");
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, gone.user.id));
    await grant(owner, { action: "reset", userId: gone.user.id });
    expect(
      await codeOf(() =>
        resetAdminSecondFactor(owner, { userId: gone.user.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await db().select().from(twoFactors).where(eq(twoFactors.userId, gone.user.id)),
    ).toHaveLength(1);
    const support = await newAdmin("support");
    expect(
      await codeOf(() =>
        withScope(support.scope, (q) =>
          q.execute(
            sql`SELECT * FROM admin_reset_second_factor(${gone.user.id}::uuid, ${newId()}::uuid, ${inviteTokenHash(newId())})`,
          ),
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P2-15] invitee: accept, refusals, re-activation, re-enrolment (L3, L4, L6)", () => {
  it("L6: each refusal is audited; `join` adds the admin row and ends the account's sessions", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("accept");
    const { inviteId, token } = await invite(owner, email, "moderator");
    const stranger = await makeUser();
    await withTotp(stranger.id);
    expect(
      await codeOf(() => acceptInvite({ token, session: fakeSession(stranger), ip: IP })),
    ).toBe("FORBIDDEN");
    const u = await makeUser({ email });
    expect(await codeOf(() => acceptInvite({ token, session: fakeSession(u), ip: IP }))).toBe(
      "MFA_REQUIRED",
    );
    await withTotp(u.id);
    expect(
      await codeOf(() =>
        acceptInvite({ token, session: fakeSession(u, { mfaVerified: false }), ip: IP }),
      ),
    ).toBe("REAUTH_REQUIRED");
    // L4: from outside the admin allowlist, refused before the definer runs.
    allow.list = "203.0.113.0/24";
    expect(
      await errorOf(() => acceptInvite({ token, session: fakeSession(u), ip: IP, headers: null })),
    ).toEqual({
      code: "FORBIDDEN",
      message: "Admin invites can only be accepted from an approved network. Ask the admin owner.",
    });
    allow.list = undefined;
    const refusals = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "admin.invite_accept_refused"), eq(auditLogs.entityId, inviteId)),
      );
    expect(refusals.map((r) => (r.meta as { status: string }).status).sort()).toEqual([
      "ip_not_allowed",
      "needs_sign_in",
      "no_totp",
      "wrong_account",
    ]);
    await addSession(u.id);
    expect(await acceptInvite({ token, session: fakeSession(u), ip: IP })).toEqual({
      team: "admin",
      status: "accepted",
      kind: "join",
    });
    expect(await sessionCount(u.id)).toBe(0);
    const [row] = await db().select().from(adminMembers).where(eq(adminMembers.userId, u.id));
    expect(row).toMatchObject({ role: "moderator", active: true, invitedBy: owner.userId });
    const [ok] = await auditFor("admin.invite_accepted", inviteId);
    expect(ok?.meta).toEqual({
      role: "moderator",
      kind: "join",
      reactivated: false,
      viaEnrolment: false,
    });
    expect(await codeOf(() => acceptInvite({ token, session: fakeSession(u), ip: IP }))).toBe(
      "NOT_FOUND",
    );
  });

  it("expiry to the minute (72 h): open at −1 min, refused at +1 min", async () => {
    const { scope: owner } = await newAdmin("owner");
    for (const [offsetMs, ok] of [
      [60_000, true],
      [-60_000, false],
    ] as const) {
      const email = fakeEmail("expiry");
      const { inviteId, token } = await invite(owner, email);
      await db()
        .update(adminInvites)
        .set({ expiresAt: new Date(Date.now() + offsetMs) })
        .where(eq(adminInvites.id, inviteId));
      const u = await makeUser({ email });
      await withTotp(u.id);
      expect(
        await codeOf(() => acceptInvite({ token, session: fakeSession(u), ip: IP })),
        String(offsetMs),
      ).toBe(ok ? undefined : "NOT_FOUND");
    }
  });

  it("L6: a removed admin re-joins with the new invite's role (reactivated); shop staff are refused", async () => {
    const { scope: owner } = await newAdmin("owner");
    const former = await newAdmin("support", "Fran Former");
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, former.user.id));
    const { inviteId, token } = await invite(owner, former.user.email, "finance");
    expect((await readInvitePage({ token, session: null, ip: IP })).kind).toBe("sign-in");
    expect(await acceptInvite({ token, session: fakeSession(former.user), ip: IP })).toMatchObject({
      status: "accepted",
    });
    const [row] = await db()
      .select()
      .from(adminMembers)
      .where(eq(adminMembers.userId, former.user.id));
    expect(row).toMatchObject({ role: "finance", active: true });
    const [ok] = await auditFor("admin.invite_accepted", inviteId);
    expect(ok?.meta).toMatchObject({ role: "finance", kind: "join", reactivated: true });
    // An account that is active shop staff can't join the admin team.
    const shop = await makeShop();
    const staffer = await makeUser();
    await makeStaff(shop.id, staffer.id, "staff");
    await withTotp(staffer.id);
    const s = await invite(owner, staffer.email);
    expect(
      await codeOf(() => acceptInvite({ token: s.token, session: fakeSession(staffer), ip: IP })),
    ).toBe("FORBIDDEN");
  });

  it("[P5-14] an accept by someone already on the team changes nothing there and uses up the link", async () => {
    const { scope: owner } = await newAdmin("owner");
    const member = await newAdmin("finance", "Mina Member");
    await withTotp(member.user.id);
    const { inviteId, token } = await invite(owner, fakeEmail("dup"), "moderator");
    await db()
      .update(adminInvites)
      .set({ email: member.user.email })
      .where(eq(adminInvites.id, inviteId));
    const accept = () => acceptInvite({ token, session: fakeSession(member.user), ip: IP });
    expect(await accept()).toEqual({ team: "admin", status: "already_member", kind: "join" });
    const used = await inviteRow(inviteId);
    expect(used.acceptedBy).toBe(member.user.id);
    expect(used.acceptedAt).toBeInstanceOf(Date);
    const [row] = await db()
      .select()
      .from(adminMembers)
      .where(eq(adminMembers.userId, member.user.id));
    expect(row).toMatchObject({ role: "finance", active: true });
    expect(await readInvitePage({ token, session: null, ip: IP })).toEqual({ kind: "closed" });
    expect(await codeOf(accept)).toBe("NOT_FOUND");
  });

  it("L4: the invite page by kind — a staff invite stays closed for an admin; a re-enrolment invite opens only for its target", async () => {
    const { scope: owner } = await newAdmin("owner");
    const admin = await newAdmin("support");
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    const so = mintShopScope({ userId: shopOwner.id, shopId: shop.id, role: "owner" });
    const staffRes = await inviteStaff(so, {
      email: admin.user.email,
      role: "staff",
      perAwardLimit: 10,
      canRevealPhone: false,
      sessionId: newId(),
      ip: IP,
    });
    const staffMail = await latestEmailTo(admin.user.email);
    const staffToken = /[?&]token=([A-Za-z0-9_-]{43})/.exec(staffMail.text)?.[1] ?? "";
    expect(staffRes.emailSent).toBe(true);
    expect(await readInvitePage({ token: staffToken, session: null, ip: IP })).toEqual({
      kind: "closed",
    });
    // An admin `join` invite for an active admin can't even be created (M4); a re-enrolment one opens for its target.
    await grant(owner, { action: "reset", userId: admin.user.id });
    const reset = await resetAdminSecondFactor(owner, {
      userId: admin.user.id,
      sessionId: sid(owner),
      ip: IP,
    });
    const token = await mailedToken(owner, reset.inviteId, admin.user.email);
    const page = await readInvitePage({ token, session: null, ip: IP });
    expect(page).toMatchObject({
      kind: "sign-in",
      team: "admin",
      inviteKind: "reenrol",
      role: "support",
    });
    // Not for anyone else signed in, and never a password step.
    const other = await makeUser();
    expect((await readInvitePage({ token, session: fakeSession(other), ip: IP })).kind).toBe(
      "other-account",
    );
    expect(
      await codeOf(() =>
        startInviteAccount({ token, name: "X", password: TEST_PASSWORD, session: null, ip: IP }),
      ),
    ).toBe("FORBIDDEN");
    // Removed in between: the page closes and the accept refuses.
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, admin.user.id));
    expect(await readInvitePage({ token, session: null, ip: IP })).toEqual({ kind: "closed" });
    await withTotp(admin.user.id);
    expect(
      await codeOf(() => acceptInvite({ token, session: fakeSession(admin.user), ip: IP })),
    ).toBe("FORBIDDEN");
  });

  it("L3: a staff and an admin accept for one account at the same moment: exactly one joins", async () => {
    const { scope: owner } = await newAdmin("owner");
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    const so = mintShopScope({ userId: shopOwner.id, shopId: shop.id, role: "owner" });
    const email = fakeEmail("both");
    await inviteStaff(so, {
      email,
      role: "staff",
      perAwardLimit: 10,
      canRevealPhone: false,
      sessionId: newId(),
      ip: IP,
    });
    const staffToken =
      /[?&]token=([A-Za-z0-9_-]{43})/.exec((await latestEmailTo(email)).text)?.[1] ?? "";
    const admin = await invite(owner, email);
    const u = await makeUser({ email });
    await withTotp(u.id);
    const results = await Promise.allSettled([
      acceptStaffInvite({ token: staffToken, session: fakeSession(u), ip: IP }),
      acceptInvite({ token: admin.token, session: fakeSession(u), ip: IP }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [staffRows, adminRows] = await Promise.all([
      db().execute(sql`SELECT 1 FROM shop_staff WHERE user_id = ${u.id}`),
      db().select().from(adminMembers).where(eq(adminMembers.userId, u.id)),
    ]);
    expect([...staffRows].length + adminRows.length).toBe(1);
  });
});

describe("[P2-15] C-123: an admin's second factor is enrolled only under an open admin invite, and only with none yet (M4)", () => {
  const handler = (path: string, headers: Headers, body: unknown) =>
    getAuth().handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: "POST",
        headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const withInvite = (headers: Headers, token: string) => {
    const h = new Headers(headers);
    h.set("cookie", `${h.get("cookie") ?? ""}; moz-invite=${token}`);
    return h;
  };

  it("enrols under the admin invite, binds the session for an hour, audits it; refuses without it and once a factor exists", async () => {
    const { scope: owner } = await newAdmin("owner");
    const email = fakeEmail("admin-enrol");
    const { inviteId, token } = await invite(owner, email);
    await startInviteAccount({
      token,
      name: "Enid",
      password: TEST_PASSWORD,
      session: null,
      ip: IP,
    });
    const signIn = await handler(
      "/sign-in/email",
      new Headers({ origin: "http://localhost:3000" }),
      {
        email,
        password: TEST_PASSWORD,
      },
    );
    expect(signIn.status).toBe(200);
    const cookies = cookieHeaderFrom(signIn);
    expect((await handler("/two-factor/enable", cookies, { password: TEST_PASSWORD })).status).toBe(
      403,
    );
    const enabled = await handler("/two-factor/enable", withInvite(cookies, token), {
      password: TEST_PASSWORD,
    });
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    const verified = await handler("/two-factor/verify-totp", withInvite(cookies, token), {
      code: totpFromUri(totpURI),
    });
    expect(verified.status).toBe(200);
    const row = await inviteRow(inviteId);
    const [user] = await db().select().from(users).where(eq(users.email, email));
    expect(row.enrolledUserId).toBe(user?.id);
    expect(row.credentialUserId).toBe(user?.id);
    expect(await auditFor("admin.invite_enrolled", inviteId)).toHaveLength(1);
    // With a verified factor, the same open invite allows no second enrolment (the gate the auth hooks call).
    expect(await inviteAllowsEnrolment(token, { id: user?.id ?? "", email })).toBe(false);
    await db()
      .delete(twoFactors)
      .where(eq(twoFactors.userId, user?.id ?? ""));
    expect(await inviteAllowsEnrolment(token, { id: user?.id ?? "", email })).toBe(true);
    await db()
      .insert(passkeys)
      .values({
        publicKey: "pk",
        userId: user?.id ?? "",
        credentialID: newId(),
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      });
    expect(await inviteAllowsEnrolment(token, { id: user?.id ?? "", email })).toBe(false);
    await db()
      .delete(passkeys)
      .where(eq(passkeys.userId, user?.id ?? ""));
    await withTotp(user?.id ?? "");
    const res = await acceptInvite({
      token,
      session: fakeSession(
        { id: user?.id ?? "", email },
        { id: row.enrolledSessionId ?? "", mfaVerified: false },
      ),
      ip: IP,
    });
    expect(res).toEqual({ team: "admin", status: "accepted", kind: "join" });
    const [accepted] = await auditFor("admin.invite_accepted", inviteId);
    expect(accepted?.meta).toMatchObject({ viaEnrolment: true });
    expect(await privilegedKind(user?.id ?? "")).toBe("admin");
  });

  it("[P5-11] L-1: a reset admin enrols only under their re-enrolment invite, never under an open staff invite to the same address", async () => {
    const { scope: owner } = await newAdmin("owner");
    const admin = await newAdmin("support");
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    await inviteStaff(mintShopScope({ userId: shopOwner.id, shopId: shop.id, role: "owner" }), {
      email: admin.user.email,
      role: "staff",
      perAwardLimit: 10,
      canRevealPhone: false,
      sessionId: newId(),
      ip: IP,
    });
    const staffToken =
      /[?&]token=([A-Za-z0-9_-]{43})/.exec((await latestEmailTo(admin.user.email)).text)?.[1] ?? "";
    expect(staffToken).not.toBe("");
    await grant(owner, { action: "reset", userId: admin.user.id });
    const reset = await resetAdminSecondFactor(owner, {
      userId: admin.user.id,
      sessionId: sid(owner),
      ip: IP,
    });
    const reenrol = await mailedToken(owner, reset.inviteId, admin.user.email);
    const who = { id: admin.user.id, email: admin.user.email };
    // No factor now: the targeted re-enrolment invite allows enrolment, the staff invite doesn't (unusable for an admin).
    expect(await inviteAllowsEnrolment(reenrol, who)).toBe(true);
    expect(await inviteAllowsEnrolment(staffToken, who)).toBe(false);
    // The same through the auth hook (P5-11, fu-B-p2c review LOW 4): their password session holding the staff-invite
    // cookie starts no enrolment and leaves no authenticator row; the same session under the re-enrolment cookie does.
    const signIn = await handler(
      "/sign-in/email",
      new Headers({ origin: "http://localhost:3000" }),
      { email: who.email, password: TEST_PASSWORD },
    );
    expect(signIn.status).toBe(200);
    const cookies = cookieHeaderFrom(signIn);
    const enable = (token: string) =>
      handler("/two-factor/enable", withInvite(cookies, token), { password: TEST_PASSWORD });
    const factors = () => db().select().from(twoFactors).where(eq(twoFactors.userId, who.id));
    expect((await enable(staffToken)).status).toBe(403);
    expect(await factors()).toHaveLength(0);
    expect((await enable(reenrol)).status).toBe(200);
    expect(await factors()).toHaveLength(1);
    // Removed admin: still an admin row, so the staff invite stays unusable; the re-enrolment invite closes too.
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, admin.user.id));
    expect(await inviteAllowsEnrolment(staffToken, who)).toBe(false);
    expect(await inviteAllowsEnrolment(reenrol, who)).toBe(false);
  });
});

describe("[P2-15] M5: one credential sweep over both invite tables and both teams", () => {
  it("keeps the password while the other table's invite is open or an admin row exists; removes it otherwise (audited)", async () => {
    const { scope: owner } = await newAdmin("owner");
    const customer = await makeUser({ password: null });
    const a = await invite(owner, customer.email);
    await startInviteAccount({
      token: a.token,
      name: "Cara",
      password: TEST_PASSWORD,
      session: fakeSession(customer),
      ip: IP,
    });
    expect((await inviteRow(a.inviteId)).credentialUserId).toBe(customer.id);
    // An open staff invite for the same address keeps it.
    const shop = await makeShop();
    const shopOwner = await makeUser();
    await makeStaff(shop.id, shopOwner.id, "owner");
    const so = mintShopScope({ userId: shopOwner.id, shopId: shop.id, role: "owner" });
    const staff = await inviteStaff(so, {
      email: customer.email,
      role: "staff",
      perAwardLimit: 10,
      canRevealPhone: false,
      sessionId: newId(),
      ip: IP,
    });
    await revokeAdminInvite(owner, { inviteId: a.inviteId, ip: IP });
    await sweepStaffInvites(SWEEP);
    // [W6 104] Not looked at for good: it comes back once the other invite has ended.
    expect((await inviteRow(a.inviteId)).sweptAt).toBeNull();
    const kept = await db().execute(
      sql`SELECT 1 FROM accounts WHERE user_id = ${customer.id} AND provider_id = 'credential'`,
    );
    expect([...kept]).toHaveLength(1);
    expect(await auditFor("admin.invite_credential_swept", customer.id)).toHaveLength(0);

    // Once nothing needs it: a second admin invite that gave the password ends unaccepted → removed, audited.
    await db().execute(
      sql`UPDATE staff_invites SET revoked_at = now() WHERE id = ${staff.inviteId}`,
    );
    // [W6 104] The other invite ended without giving a password: the first one's goes now.
    await sweepStaffInvites(SWEEP);
    expect((await inviteRow(a.inviteId)).sweptAt).not.toBeNull();
    expect(await privilegedKind(customer.id)).toBeNull();
    expect(await auditFor("admin.invite_credential_swept", customer.id)).toHaveLength(1);
    const lone = await makeUser({ password: null });
    const b = await invite(owner, lone.email);
    await startInviteAccount({
      token: b.token,
      name: "Lee",
      password: TEST_PASSWORD,
      session: fakeSession(lone),
      ip: IP,
    });
    await withTotp(lone.id);
    await revokeAdminInvite(owner, { inviteId: b.inviteId, ip: IP });
    await sweepStaffInvites(SWEEP);
    const gone = await db().execute(
      sql`SELECT 1 FROM accounts WHERE user_id = ${lone.id} AND provider_id = 'credential'`,
    );
    expect([...gone]).toHaveLength(0);
    const [swept] = await auditFor("admin.invite_credential_swept", lone.id);
    expect(swept?.meta).toEqual({ inviteId: b.inviteId });

    // An admin row keeps it even with every invite closed.
    const member = await newAdmin("support");
    const c = await db()
      .insert(adminInvites)
      .values({
        id: newId(),
        email: member.user.email,
        role: "support",
        tokenHash: inviteTokenHash(newId()),
        expiresAt: new Date(Date.now() - 60_000),
        credentialUserId: member.user.id,
      })
      .returning({ id: adminInvites.id });
    await sweepStaffInvites(SWEEP);
    expect((await inviteRow(c[0]?.id ?? "")).sweptAt).not.toBeNull();
    expect(await privilegedKind(member.user.id)).toBe("admin");
  });
});
