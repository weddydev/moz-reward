import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { enrolmentHeld, enrolmentInvite } from "@/server/auth/invite-enrolment";
import { hashPassword } from "@/server/auth/password";
import type { AuthSession } from "@/server/auth/session";
import { acceptInvite, INVITE_MESSAGES } from "@/server/auth/staff-invite";
import { type AdminScope, authScope, mintAdminScope, systemScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  adminInvites,
  adminMembers,
  dataRequests,
  passkeys,
  passwordResets,
  sessions,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
  verifications,
} from "@/server/db/schema";
import { poolFor, withScope } from "@/server/repos/_base";
import { sweepInviteCredential } from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { makePlaceholderPasskey } from "@/server/testing/factories";
import { cookieHeaderFrom, TEST_PASSWORD } from "../fixtures/auth";
import {
  makeAdmin,
  makeBreakGlass,
  makeCustomerProfile,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";

/**
 * P5-14 fu-A-pwreset step A (docs/plans/fu-A-pwreset.md; security design check 23 Dec 2026): migration 0159's walls.
 * Who gets a link and every refusal, the caps, the token's life, the one transaction that changes the password, and rule
 * 4 both ways: one mailbox never replaces the password and the second factor within 72 h. Each definer is called as the
 * login role that 0160 or 0161 lets run it.
 */
/** Each definer and who else may run it: the web, the identity layer, the mail job, or the invites' definers. */
const DEFINERS: Readonly<Record<string, readonly string[]>> = {
  "password_reset_open(uuid, uuid)": ["moz_auth"],
  "admin_password_reset_open(uuid, uuid)": ["moz_app"],
  "password_reset_token(uuid, text)": ["moz_worker"],
  "password_reset_mailed(uuid)": ["moz_worker"],
  "password_reset_live(text)": ["moz_auth"],
  "password_reset_complete(text, text, boolean)": ["moz_auth"],
  "password_reset_hold(uuid)": ["moz_admin_team", "moz_auth", "moz_invite"],
};
const HELPERS = [
  "password_reset_lock(uuid)",
  "password_reset_factor(uuid)",
  "password_reset_refusal(uuid, text, uuid)",
  "password_resets_guard()",
  "password_resets_retention_guard()",
];
const AUTH = authScope("P5-14 tests: the invitee's definers");
const WORKER = systemScope("P5-14 tests: the erasure job");
const DENIED = "42501";
/** Either side of rule 4's 72 h. */
const INSIDE = "71 hours 59 minutes";
const OUTSIDE = "72 hours 1 minute";

const hash = () => inviteTokenHash(randomBytes(32).toString("base64url"));
const ago = (interval: string) => sql`now() - ${interval}::interval`;

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "THROWN";
  }
  return undefined;
}

async function one<T extends Record<string, unknown>>(q: SQL, on = db()): Promise<T> {
  const [row] = [...(await on.execute<T>(q))];
  if (!row) throw new Error("no row");
  return row as T;
}

// ── People ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}

async function admin(role: "owner" | "support" = "owner", totp = true) {
  const user = await makeUser({ name: "Ada Admin" });
  await makeAdmin(user.id, role);
  if (totp) await withTotp(user.id);
  return { user, scope: mintAdminScope({ userId: user.id, role }) };
}

/** A protected shop team member with a password. */
async function member(role: "owner" | "staff" = "staff", totp = true) {
  const shop = await makeShop();
  if (role === "staff") await makeStaff(shop.id, (await makeUser()).id, "owner");
  const user = await makeUser({ name: "Sam Staff" });
  await makeStaff(shop.id, user.id, role);
  if (totp) await withTotp(user.id);
  return { shop, user };
}

async function addSession(userId: string): Promise<string> {
  const id = newId();
  await db()
    .insert(sessions)
    .values({ id, userId, token: newId(), expiresAt: new Date(Date.now() + 3_600_000) });
  return id;
}

// ── The definers ────────────────────────────────────────────────────────────────────────────────────────────────
const open = async (userId: string) => {
  const id = newId();
  const r = await one<{ status: string; recent: number }>(
    sql`SELECT * FROM password_reset_open(${userId}::uuid, ${id}::uuid)`,
    dbAs("auth"),
  );
  return { ...r, id };
};
/** As the web, with an admin scope's settings, as `withScope` sets them. */
const adminOpen = async (scope: { userId: string }, userId: string) => {
  const id = newId();
  const status = await dbAs("app").transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.scope', 'admin', true),
                                set_config('app.user_id', ${scope.userId}, true)`);
    const rows = await tx.execute<{ s: string }>(
      sql`SELECT admin_password_reset_open(${userId}::uuid, ${id}::uuid) AS s`,
    );
    return [...rows][0]?.s;
  });
  return { status, id };
};
const setToken = async (id: string, h = hash()) => {
  const { s } = await one<{ s: string }>(
    sql`SELECT password_reset_token(${id}::uuid, ${h}) AS s`,
    dbAs("system"),
  );
  return { status: s, hash: h };
};
const mailed = async (id: string) =>
  (await one<{ ok: boolean }>(sql`SELECT password_reset_mailed(${id}::uuid) AS ok`, dbAs("system")))
    .ok;
const liveRow = (h: string) =>
  one<{
    live: boolean;
    is_admin: boolean;
    reason: string | null;
    reset_id: string | null;
    user_id: string | null;
  }>(sql`SELECT * FROM password_reset_live(${h})`, dbAs("auth"));
const live = async (h: string) => {
  const { live: usable, is_admin } = await liveRow(h);
  return { live: usable, is_admin };
};
const NEW_HASH = await hashPassword("a-brand-new-long-password-7");
const complete = (h: string, network = false) =>
  one<{
    status: string;
    reason: string | null;
    reset_id: string | null;
    user_id: string | null;
    channel: string | null;
  }>(sql`SELECT * FROM password_reset_complete(${h}, ${NEW_HASH}, ${network})`, dbAs("auth"));
const hold = async (userId: string) =>
  (
    await one<{ h: string | null }>(
      sql`SELECT password_reset_hold(${userId}::uuid) AS h`,
      dbAs("auth"),
    )
  ).h;

/** A mailed, usable link. */
async function link(userId: string, by?: { userId: string }) {
  const { status, id } = by ? await adminOpen(by, userId) : await open(userId);
  expect(status).toBe("opened");
  const t = await setToken(id);
  expect(t.status).toBe("set");
  expect(await mailed(id)).toBe(true);
  return { id, hash: t.hash };
}

async function row(id: string) {
  const [r] = await db().select().from(passwordResets).where(eq(passwordResets.id, id));
  if (!r) throw new Error("no reset row");
  return r;
}

const passwordOf = async (userId: string) =>
  (
    await db()
      .select({ password: accounts.password })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")))
  )[0]?.password;

/** A reset used that long ago, as the definer leaves it. */
async function usedReset(userId: string, interval: string, factorConfirmed: boolean) {
  await db()
    .insert(passwordResets)
    .values({
      id: newId(),
      userId,
      channel: "self",
      tokenHash: hash(),
      createdAt: ago("80 hours"),
      expiresAt: ago("70 hours"),
      mailedAt: ago("79 hours"),
      usedAt: ago(interval),
      factorConfirmed,
    });
}

/** Changes rows past the guards (replica mode: no triggers), for states only time can bring. */
const pastTheGuard = (change: SQL) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });

/** Dates a person's links back. */
const age = (id: string, interval: string) =>
  pastTheGuard(sql`UPDATE password_resets SET created_at = created_at - ${interval}::interval,
    expires_at = expires_at - ${interval}::interval WHERE id = ${id}::uuid`);

/** Until a query like this one waits for a lock (`on`: of that kind). */
const waits = (like: string, on = "%") =>
  expect
    .poll(async () =>
      one<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event LIKE ${on}
           AND query LIKE ${like}`).then((w) => w.n),
    )
    .toBeGreaterThan(0);

const staffReset = async (scope: AdminScope, shopId: string, userId: string) => {
  const rows = await withScope(scope, (q) =>
    q.execute<{ status: string }>(
      sql`SELECT status FROM admin_reset_staff_second_factor(${shopId}::uuid, ${userId}::uuid, ${newId()}::uuid, ${hash()})`,
    ),
  );
  return [...rows][0]?.status;
};
const adminReset = async (scope: AdminScope, userId: string) => {
  const rows = await withScope(scope, (q) =>
    q.execute<{ status: string }>(
      sql`SELECT status FROM admin_reset_second_factor(${userId}::uuid, ${newId()}::uuid, ${hash()})`,
    ),
  );
  return [...rows][0]?.status;
};

/** The person's two-step link, made that long ago; still unaccepted, past its 24 h unless told otherwise. */
async function reenrolRow(
  target: { id: string; email: string },
  shopId: string | null,
  made: string,
  over: { expiresAt?: Date | SQL; revokedAt?: Date } = {},
) {
  const values = {
    id: newId(),
    email: target.email.toLowerCase(),
    kind: "reenrol" as const,
    targetUserId: target.id,
    tokenHash: hash(),
    createdAt: ago(made),
    expiresAt: over.expiresAt ?? ago("1 hour"),
    revokedAt: over.revokedAt ?? null,
  };
  await db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    if (shopId) await tx.insert(staffInvites).values({ ...values, shopId, role: "staff" });
    else await tx.insert(adminInvites).values({ ...values, role: "support" });
  });
}

describe("[P5-14] password reset: rights", () => {
  it("the definers belong to moz_admin_2fa_reset with a fixed search_path; each runs for the one login role that needs it, no helper for any", async () => {
    for (const fn of [...Object.keys(DEFINERS), ...HELPERS]) {
      const got = await one(sql`
        SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef, p.proconfig AS config,
               ARRAY(SELECT r FROM unnest(ARRAY['moz_app', 'moz_auth', 'moz_worker']) r
                      WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS login,
               ARRAY(SELECT a.grantee::regrole::text
                       FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE a.grantee <> p.proowner ORDER BY 1) AS grants
          FROM pg_proc p WHERE p.oid = ${`public.${fn}`}::regprocedure`);
      const grants = DEFINERS[fn];
      expect(got, fn).toMatchObject({
        config: ["search_path=pg_catalog, public, pg_temp"],
        login: (grants ?? []).filter((r) => ["moz_app", "moz_auth", "moz_worker"].includes(r)),
      });
      if (grants) {
        expect(got, fn).toMatchObject({ owner: "moz_admin_2fa_reset", secdef: true });
        expect(got.grants, fn).toEqual(grants);
      } else {
        expect(got.secdef, fn).toBe(false);
        expect(got.grants, fn).toEqual(fn.includes("guard") ? [] : ["moz_admin_2fa_reset"]);
      }
    }
  });

  it("the web roles can't touch the table; the worker sees whose a link is, never its token, and can't write", async () => {
    const { user } = await member();
    const { id } = await open(user.id);
    const insert = sql`INSERT INTO password_resets (id, user_id, channel) VALUES (${newId()}::uuid, ${user.id}::uuid, 'self')`;
    const update = sql`UPDATE password_resets SET revoked_at = now() WHERE id = ${id}::uuid`;
    for (const role of ["app", "auth"] as const)
      for (const q of [
        sql`SELECT id FROM password_resets`,
        insert,
        update,
        sql`DELETE FROM password_resets`,
      ])
        expect(await codeOf(() => dbAs(role).execute(q)), role).toBe(DENIED);
    const worker = dbAs("system");
    expect(
      await codeOf(() =>
        worker.execute(
          sql`SELECT id, created_at, user_id, channel, requested_by FROM password_resets`,
        ),
      ),
    ).toBe(undefined);
    for (const q of [
      sql`SELECT token_hash FROM password_resets`,
      sql`SELECT expires_at, mailed_at, used_at, revoked_at FROM password_resets`,
      insert,
      update,
    ])
      expect(await codeOf(() => worker.execute(q))).toBe(DENIED);
  });

  it("the definer role changes a password it can't read, on the password sign-in's row only", async () => {
    const got = await one(sql`
      SELECT has_column_privilege('moz_admin_2fa_reset', 'accounts', 'password', 'SELECT') AS reads,
             has_column_privilege('moz_admin_2fa_reset', 'accounts', 'password', 'UPDATE') AS writes,
             has_table_privilege('moz_admin_2fa_reset', 'accounts', 'INSERT') AS adds,
             has_table_privilege('moz_admin_2fa_reset', 'accounts', 'DELETE') AS deletes,
             has_any_column_privilege('moz_admin_2fa_reset', 'two_factors', 'UPDATE') AS factor`);
    expect(got).toEqual({ reads: false, writes: true, adds: false, deletes: false, factor: false });
    const { user } = await member();
    await db()
      .insert(accounts)
      .values({ userId: user.id, providerId: "google", accountId: newId(), password: "kept" });
    const changed = await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL ROLE moz_admin_2fa_reset`);
      const seen = await tx.execute(
        sql`SELECT provider_id FROM accounts WHERE user_id = ${user.id}::uuid`,
      );
      const rows = await tx.execute(
        sql`UPDATE accounts SET password = 'x' WHERE user_id = ${user.id}::uuid RETURNING provider_id`,
      );
      await tx.execute(sql`RESET ROLE`);
      return [[...seen], [...rows]];
    });
    expect(changed).toEqual([[{ provider_id: "credential" }], [{ provider_id: "credential" }]]);
  });
});

describe("[P5-14] password reset: who gets a link", () => {
  it("a shop owner and a staff member with a second factor (app or passkey) do", async () => {
    for (const role of ["owner", "staff"] as const) {
      const { user } = await member(role);
      const r = await open(user.id);
      expect(r).toMatchObject({ status: "opened" });
      expect(await row(r.id)).toMatchObject({
        userId: user.id,
        channel: "self",
        requestedBy: null,
        tokenHash: null,
        expiresAt: null,
      });
    }
    const { user } = await member("staff", false);
    expect((await open(user.id)).status).toBe("no_factor");
    await makePlaceholderPasskey(user.id);
    expect((await open(user.id)).status).toBe("opened");
  });

  it("every refusal writes no row: customers, no password, blocked, erased, deletion pending, admins", async () => {
    const cases: Record<string, string> = {};
    const customer = await makeUser({ password: null });
    await makeCustomerProfile(customer.id);
    cases[customer.id] = "customer";
    const { shop } = await member();
    const noPassword = await makeUser({ password: null });
    await makeStaff(shop.id, noPassword.id);
    await withTotp(noPassword.id);
    cases[noPassword.id] = "no_password";
    const former = await makeUser({ password: null });
    await makeStaff(shop.id, former.id, "staff", { active: false });
    cases[former.id] = "no_password";
    const blocked = (await member()).user;
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    cases[blocked.id] = "unavailable";
    const leaving = (await member()).user;
    await db()
      .insert(dataRequests)
      .values({
        userId: leaving.id,
        kind: "deletion",
        source: "admin",
        requestedBy: (await admin()).user.id,
        status: "pending",
        dueAt: new Date(),
      });
    cases[leaving.id] = "unavailable";
    const erased = (await member()).user;
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));
    cases[erased.id] = "unavailable";
    // Invited: a password, but no finished two-step and no team yet.
    cases[(await makeUser()).id] = "no_factor";
    // Removed without two-step: refused, also after a two-step reset long ago (that exception is for active members).
    const left = await member("staff", false);
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, left.user.id));
    await reenrolRow(left.user, left.shop.id, OUTSIDE);
    cases[left.user.id] = "no_factor";
    cases[newId()] = "unavailable";
    const removed = await admin("support");
    await db()
      .update(adminMembers)
      .set({ active: false })
      .where(eq(adminMembers.userId, removed.user.id));
    cases[removed.user.id] = "removed_admin";
    cases[(await admin("support")).user.id] = "admin";
    const sealed = await makeUser();
    await makeBreakGlass(sealed.id);
    cases[sealed.id] = "break_glass";
    for (const [userId, status] of Object.entries(cases)) {
      expect((await open(userId)).status, status).toBe(status);
      expect(
        await db().select().from(passwordResets).where(eq(passwordResets.userId, userId)),
      ).toHaveLength(0);
    }
  });

  it("a shop member whose two-step was reset over 72 h ago and never set up again may; an admin may not", async () => {
    const boss = await admin();
    const { shop, user } = await member("staff", false);
    await reenrolRow(user, shop.id, OUTSIDE);
    expect((await open(user.id)).status).toBe("opened");
    const target = await admin("support", false);
    await reenrolRow(target.user, null, OUTSIDE);
    expect((await adminOpen(boss.scope, target.user.id)).status).toBe("no_factor");
  });

  it("someone removed from every team with two-step on, and the owner of a suspended or closed shop, still may", async () => {
    const removed = await member();
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(eq(shopStaff.userId, removed.user.id));
    const l = await link(removed.user.id);
    expect((await complete(l.hash)).status).toBe("completed");
    const team = await db().select().from(shopStaff).where(eq(shopStaff.userId, removed.user.id));
    expect(team.map((t) => t.active)).toEqual([false]);
    for (const status of ["suspended", "closed"] as const) {
      const { shop, user } = await member("owner");
      await pastTheGuard(sql`UPDATE shops SET status = ${status} WHERE id = ${shop.id}::uuid`);
      const own = await link(user.id);
      expect((await complete(own.hash)).status, status).toBe("completed");
    }
  });

  it("only an active admin owner sends one: to another admin or an active team member, never to themself", async () => {
    const boss = await admin();
    const support = await admin("support");
    const { user } = await member();
    for (const target of [support.user.id, user.id]) {
      const r = await adminOpen(boss.scope, target);
      expect(r.status).toBe("opened");
      expect(await row(r.id)).toMatchObject({ channel: "admin", requestedBy: boss.user.id });
    }
    expect((await adminOpen(boss.scope, boss.user.id)).status).toBe("self");
    expect((await adminOpen(boss.scope, (await makeUser()).id)).status).toBe("not_member");
    const sealed = await makeUser();
    await makeBreakGlass(sealed.id);
    expect((await adminOpen(boss.scope, sealed.id)).status).toBe("break_glass");
    expect(await codeOf(() => adminOpen(support.scope, user.id))).toBe(DENIED);
    expect(await codeOf(() => adminOpen({ userId: user.id }, support.user.id))).toBe(DENIED);
  });

  it("an admin's link dies when its sender stops being an admin owner", async () => {
    const boss = await admin();
    await admin(); // the platform keeps an owner
    const target = await admin("support");
    const l = await link(target.user.id, boss.scope);
    expect(await live(l.hash)).toEqual({ live: true, is_admin: true });
    await db()
      .update(adminMembers)
      .set({ role: "support" })
      .where(eq(adminMembers.userId, boss.user.id));
    expect(await live(l.hash)).toEqual({ live: false, is_admin: false });
    expect(await complete(l.hash, true)).toMatchObject({
      status: "refused",
      reason: "not_allowed",
    });
  });
});

describe("[P5-14] password reset: the caps", () => {
  it("10 of a person's own in 24 h, 100 in all; links an admin sends count towards neither and stop at neither", async () => {
    await pastTheGuard(
      sql`UPDATE password_resets SET created_at = created_at - interval '25 hours'`,
    );
    const boss = await admin();
    const { user } = await member();
    const fill = (userId: string, n: number, channel: "self" | "admin") =>
      db()
        .insert(passwordResets)
        .values(Array.from({ length: n }, () => ({ id: newId(), userId, channel })));
    await fill(user.id, 9, "self");
    await fill(user.id, 120, "admin");
    expect(await open(user.id)).toMatchObject({ status: "opened", recent: 10 });
    expect(await open(user.id)).toMatchObject({ status: "limited", recent: 10 });
    expect((await adminOpen(boss.scope, user.id)).status).toBe("opened");
    const other = (await member()).user;
    await fill((await makeUser()).id, 89, "self");
    expect(await open(other.id)).toMatchObject({ status: "opened", recent: 100 });
    const third = (await member()).user;
    expect(await open(third.id)).toMatchObject({ status: "capped", recent: 100 });
    expect((await adminOpen(boss.scope, third.id)).status).toBe("opened");
    // 24 h later they count no more.
    await pastTheGuard(
      sql`UPDATE password_resets SET created_at = created_at - interval '24 hours 1 minute'`,
    );
    expect(await open(user.id)).toMatchObject({ status: "opened", recent: 1 });
  });
});

describe("[P5-14] password reset: the token and the mail", () => {
  it("30 minutes from the token, not from the request; a retry's token replaces the one before", async () => {
    const { user } = await member();
    const { id } = await open(user.id);
    await age(id, "1 hour 59 minutes");
    const first = await setToken(id);
    expect(first.status).toBe("set");
    const { left } = await one<{ left: number }>(sql`
      SELECT extract(epoch FROM expires_at - now())::int AS left FROM password_resets WHERE id = ${id}::uuid`);
    expect(left).toBeGreaterThan(29 * 60);
    expect(left).toBeLessThanOrEqual(30 * 60);
    const second = await setToken(id);
    expect(second.status).toBe("set");
    expect(await live(first.hash)).toEqual({ live: false, is_admin: false });
    expect(await live(second.hash)).toEqual({ live: true, is_admin: false });
    expect(await mailed(id)).toBe(true);
    expect((await setToken(id)).status).toBe("mailed");
    expect(await live(second.hash)).toEqual({ live: true, is_admin: false });
  });

  it("nothing is mailed over 2 h later, for a closed link, or for someone who may no longer have one", async () => {
    const { user } = await member();
    const late = await open(user.id);
    await age(late.id, "2 hours");
    expect((await setToken(late.id)).status).toBe("late");
    expect((await setToken(newId())).status).toBe("closed");
    expect(await mailed(newId())).toBe(false);
    const next = await open(user.id);
    expect(await mailed(next.id)).toBe(false); // no token yet
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, user.id));
    expect((await setToken(next.id)).status).toBe("unavailable");
    expect(await codeOf(() => setToken(next.id, "short"))).toBe("22023");
  });

  it("an older link works until the newer one is mailed; a limited or refused request ends nothing", async () => {
    const { user } = await member();
    const old = await link(user.id);
    const next = await open(user.id);
    expect((await live(old.hash)).live).toBe(true);
    const t = await setToken(next.id);
    expect((await live(old.hash)).live).toBe(true);
    expect(await mailed(next.id)).toBe(true);
    expect((await live(old.hash)).live).toBe(false);
    expect((await row(old.id)).revokedAt).not.toBeNull();
    expect((await live(t.hash)).live).toBe(true);
    await db()
      .insert(passwordResets)
      .values(
        Array.from({ length: 10 }, () => ({
          id: newId(),
          userId: user.id,
          channel: "self" as const,
        })),
      );
    expect((await open(user.id)).status).toBe("limited");
    expect((await live(t.hash)).live).toBe(true);
    // The older request's mail going out late ends the older ones only, never the newer link.
    expect(await mailed(old.id)).toBe(false);
    expect((await live(t.hash)).live).toBe(true);
  });
});

describe("[P5-14] password reset: choosing the new password", () => {
  it("replaces the password, ends every session, trusted device and half-finished sign-in; keeps the second factor, team and address", async () => {
    const { shop, user } = await member();
    const stranger = (await member()).user;
    await makePlaceholderPasskey(user.id);
    for (const who of [user, stranger]) {
      await addSession(who.id);
      await db()
        .insert(verifications)
        .values(
          ["trust-device-", "2fa-", "ml-"].map((p) => ({
            identifier: `${p}${newId()}`,
            value: who.id,
            expiresAt: new Date(Date.now() + 600_000),
          })),
        );
    }
    const before = await passwordOf(stranger.id);
    const l = await link(user.id);
    const spare = await open(user.id);
    expect(await complete(l.hash)).toEqual({
      status: "completed",
      reason: null,
      reset_id: l.id,
      user_id: user.id,
      channel: "self",
    });
    expect(await passwordOf(user.id)).toBe(NEW_HASH);
    expect(await passwordOf(stranger.id)).toBe(before);
    const left = async (id: string) => ({
      sessions: (await db().select().from(sessions).where(eq(sessions.userId, id))).length,
      records: (await db().select().from(verifications).where(eq(verifications.value, id)))
        .map((v) => v.identifier.replace(/[0-9a-f]{8}-.*/, ""))
        .sort(),
    });
    expect(await left(user.id)).toEqual({ sessions: 0, records: ["ml-"] });
    expect(await left(stranger.id)).toEqual({
      sessions: 1,
      records: ["2fa-", "ml-", "trust-device-"],
    });
    expect(await db().select().from(twoFactors).where(eq(twoFactors.userId, user.id))).toHaveLength(
      1,
    );
    expect(await db().select().from(passkeys).where(eq(passkeys.userId, user.id))).toHaveLength(1);
    const [team] = await db().select().from(shopStaff).where(eq(shopStaff.userId, user.id));
    expect(team).toMatchObject({ shopId: shop.id, active: true, role: "staff" });
    const [now] = await db().select().from(users).where(eq(users.id, user.id));
    expect(now).toMatchObject({ email: user.email, twoFactorEnabled: true });
    expect(await row(l.id)).toMatchObject({ factorConfirmed: true, revokedAt: null });
    expect((await row(spare.id)).revokedAt).not.toBeNull();
  });

  it("works once: a second use, two at once, an expired, revoked or unknown link change nothing", async () => {
    const { user } = await member();
    const l = await link(user.id);
    const both = await Promise.all([complete(l.hash), complete(l.hash)]);
    expect(both.map((r) => r.status).sort()).toEqual(["closed", "completed"]);
    await db().update(accounts).set({ password: "later" }).where(eq(accounts.userId, user.id));
    expect(await complete(l.hash)).toMatchObject({ status: "closed", reason: "used" });
    expect(await complete(hash())).toMatchObject({
      status: "closed",
      reason: "unknown",
      user_id: null,
    });
    const old = await link(user.id);
    await age(old.id, "30 minutes");
    expect((await live(old.hash)).live).toBe(false);
    expect(await complete(old.hash)).toMatchObject({ status: "closed", reason: "expired" });
    const replaced = await link(user.id);
    await link(user.id);
    expect(await complete(replaced.hash)).toMatchObject({ status: "closed", reason: "revoked" });
    expect(await passwordOf(user.id)).toBe("later");
  });

  it("never adds a password, takes only an Argon2id hash, and asks an admin for the admin network", async () => {
    const { user } = await member();
    const l = await link(user.id);
    await db().delete(accounts).where(eq(accounts.userId, user.id));
    expect(await complete(l.hash)).toMatchObject({ status: "refused", reason: "no_password" });
    expect(await passwordOf(user.id)).toBeUndefined();
    for (const bad of ["plain", "$argon2i$v=19$m=1$x$y", ""])
      expect(
        await codeOf(() =>
          db().execute(sql`SELECT * FROM password_reset_complete(${l.hash}, ${bad}, true)`),
        ),
      ).toBe("22023");
    const boss = await admin();
    const target = await admin("support");
    const sent = await link(target.user.id, boss.scope);
    expect(await complete(sent.hash, false)).toMatchObject({
      status: "refused",
      reason: "network",
    });
    expect((await live(sent.hash)).live).toBe(true);
    expect((await complete(sent.hash, true)).status).toBe("completed");
  });

  it("the person is checked again at use: blocked, without a factor or an admin since", async () => {
    const changes: [string, (id: string) => Promise<unknown>][] = [
      [
        "unavailable",
        (id) => db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, id)),
      ],
      ["no_factor", (id) => db().delete(twoFactors).where(eq(twoFactors.userId, id))],
      ["admin", (id) => makeAdmin(id, "support")],
    ];
    for (const [reason, change] of changes) {
      const { user } = await member();
      const before = await passwordOf(user.id);
      const l = await link(user.id);
      await change(user.id);
      // The same reason before the slow checks, for the audit log.
      expect(await liveRow(l.hash), reason).toMatchObject({
        live: false,
        is_admin: false,
        reason,
        user_id: user.id,
      });
      expect(await complete(l.hash, true), reason).toMatchObject({ status: "refused", reason });
      expect(await passwordOf(user.id), reason).toBe(before);
    }
  });
});

describe("[P5-14] password reset: why a link is dead, for the audit log (rule 10)", () => {
  it("used, revoked or expired, with its row and its person; an unknown one names nobody; asking changes nothing", async () => {
    const { user } = await member();
    const used = await link(user.id);
    await complete(used.hash);
    const revoked = await link((await member()).user.id);
    const expired = await link((await member()).user.id);
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(
        sql`UPDATE password_resets SET revoked_at = now() WHERE id = ${revoked.id}::uuid`,
      );
      await tx.execute(
        sql`UPDATE password_resets SET expires_at = now() WHERE id = ${expired.id}::uuid`,
      );
    });
    const before = await passwordOf(user.id);
    for (const [reason, l] of Object.entries({ used, revoked, expired })) {
      const row = await liveRow(l.hash);
      expect(row, reason).toMatchObject({ live: false, is_admin: false, reason, reset_id: l.id });
      expect(row.user_id, reason).toEqual(expect.any(String));
    }
    expect(await liveRow(hash())).toEqual({
      live: false,
      is_admin: false,
      reason: "unknown",
      reset_id: null,
      user_id: null,
    });
    const open = await link((await member()).user.id);
    expect(await liveRow(open.hash)).toMatchObject({ live: true, reason: null, reset_id: open.id });
    expect(await passwordOf(user.id)).toBe(before);
  });
});

describe("[P5-14] password reset: rule 4, never both from one mailbox within 72 h", () => {
  it("no password link while a two-step link is open or was made in the last 72 h, whatever became of it", async () => {
    const boss = await admin();
    for (const team of ["shop", "admin"] as const) {
      const person = async () => {
        if (team === "admin") return { user: (await admin("support")).user, shopId: null };
        const m = await member();
        return { user: m.user, shopId: m.shop.id as string };
      };
      const ask = async (id: string) =>
        team === "admin" ? (await adminOpen(boss.scope, id)).status : (await open(id)).status;
      // Made 71 h 59 min ago, expired and never revoked: still too soon.
      const a = await person();
      await reenrolRow(a.user, a.shopId, INSIDE);
      expect(await ask(a.user.id), team).toBe("two_step_recent");
      // Revoked at once: still counts.
      const b = await person();
      await reenrolRow(b.user, b.shopId, INSIDE, { revokedAt: new Date() });
      expect(await ask(b.user.id), team).toBe("two_step_recent");
      // Just over 72 h, expired and unrevoked: not open, so it holds nothing back.
      const c = await person();
      await reenrolRow(c.user, c.shopId, OUTSIDE);
      expect(await ask(c.user.id), team).toBe("opened");
      // Over 72 h but still open: blocked.
      const d = await person();
      await reenrolRow(d.user, d.shopId, OUTSIDE, { expiresAt: new Date(Date.now() + 3_600_000) });
      expect(await ask(d.user.id), team).toBe("two_step_recent");
      // Made after the link was mailed: the link stops at mailing and at use.
      const e = await person();
      const l = await link(e.user.id, team === "admin" ? boss.scope : undefined);
      const waiting =
        team === "admin" ? await adminOpen(boss.scope, e.user.id) : await open(e.user.id);
      await reenrolRow(e.user, e.shopId, "1 minute");
      expect((await setToken(waiting.id)).status, team).toBe("two_step_recent");
      expect((await live(l.hash)).live, team).toBe(false);
      expect(await complete(l.hash, true), team).toMatchObject({
        status: "refused",
        reason: "two_step_recent",
      });
    }
  });

  it("no two-step reset within 72 h of a used password reset; an unused request blocks nothing and ends", async () => {
    const boss = await admin();
    const a = await member();
    await usedReset(a.user.id, INSIDE, true);
    expect(await staffReset(boss.scope, a.shop.id, a.user.id)).toBe("password_reset");
    expect(
      await db().select().from(twoFactors).where(eq(twoFactors.userId, a.user.id)),
    ).toHaveLength(1);
    const b = await member();
    await usedReset(b.user.id, OUTSIDE, true);
    const unused = await link(b.user.id);
    expect(await staffReset(boss.scope, b.shop.id, b.user.id)).toBe("reset");
    expect((await row(unused.id)).revokedAt).not.toBeNull();
    const c = await admin("support");
    await usedReset(c.user.id, INSIDE, true);
    expect(await adminReset(boss.scope, c.user.id)).toBe("password_reset");
    const d = await admin("support");
    await usedReset(d.user.id, OUTSIDE, true);
    const sent = await link(d.user.id, boss.scope);
    expect(await adminReset(boss.scope, d.user.id)).toBe("reset");
    expect((await row(sent.id)).revokedAt).not.toBeNull();
  });

  it("both at the same moment: exactly one wins, for staff and for admins", async () => {
    const boss = await admin();
    for (let i = 0; i < 6; i++) {
      const isAdmin = i % 2 === 1;
      const m = await member();
      const userId = isAdmin ? (await admin("support")).user.id : m.user.id;
      const l = await link(userId, isAdmin ? boss.scope : undefined);
      const twoStep = () =>
        isAdmin ? adminReset(boss.scope, userId) : staffReset(boss.scope, m.shop.id, userId);
      const [p, t] =
        i % 4 < 2
          ? await Promise.all([complete(l.hash, true), twoStep()])
          : await Promise.all([twoStep(), complete(l.hash, true)]).then(
              ([x, y]) => [y, x] as const,
            );
      expect([p.status === "completed", t === "reset"].filter(Boolean), `${i}`).toHaveLength(1);
    }
  });

  it("whichever starts first, the second waits for it and is refused", async () => {
    const boss = await admin();
    for (const isAdmin of [false, true]) {
      const person = async () => {
        const m = await member();
        const userId = isAdmin ? (await admin("support")).user.id : m.user.id;
        return {
          userId,
          shopId: m.shop.id,
          l: await link(userId, isAdmin ? boss.scope : undefined),
        };
      };
      // The password reset is under way, not committed: the two-step reset waits, then sees it.
      const a = await person();
      let twoStep: Promise<string | undefined> | undefined;
      await db().transaction(async (tx) => {
        await tx.execute(
          sql`SELECT * FROM password_reset_complete(${a.l.hash}, ${NEW_HASH}, true)`,
        );
        twoStep = isAdmin
          ? adminReset(boss.scope, a.userId)
          : staffReset(boss.scope, a.shopId, a.userId);
        await waits("%_second_factor(%");
      });
      expect(await twoStep, `${isAdmin}`).toBe("password_reset");
      // The other way round: the new password waits, then finds its link ended.
      const b = await person();
      const before = await passwordOf(b.userId);
      let password: ReturnType<typeof complete> | undefined;
      await db().transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.scope', 'admin', true),
                                    set_config('app.user_id', ${boss.user.id}, true)`);
        await tx.execute(
          isAdmin
            ? sql`SELECT * FROM admin_reset_second_factor(${b.userId}::uuid, ${newId()}::uuid, ${hash()})`
            : sql`SELECT * FROM admin_reset_staff_second_factor(${b.shopId}::uuid, ${b.userId}::uuid, ${newId()}::uuid, ${hash()})`,
        );
        password = complete(b.l.hash, true);
        await waits("%password_reset_complete(%");
      });
      expect(await password, `${isAdmin}`).toMatchObject({ status: "closed", reason: "revoked" });
      expect(await passwordOf(b.userId)).toBe(before);
    }
  });

  describe("invites within 72 h of a used reset", () => {
    const mark = async (team: "staff" | "admin", h: string, userId: string, sessionId: string) => {
      const fn = sql.raw(`${team}_invite_mark_enrolled`);
      const rows = await poolFor(AUTH).execute<{ ok: boolean }>(
        sql`SELECT ${fn}(${h}, ${userId}::uuid, ${sessionId}::uuid) AS ok`,
      );
      return [...rows][0]?.ok;
    };
    const accept = async (
      team: "staff" | "admin",
      h: string,
      userId: string,
      sessionId: string,
      mfa: boolean,
    ) => {
      const rows = await poolFor(AUTH).execute<{ status: string }>(
        team === "staff"
          ? sql`SELECT status FROM staff_invite_accept(${h}, ${userId}::uuid, ${sessionId}::uuid, ${mfa}, ${newId()}::uuid)`
          : sql`SELECT status FROM admin_invite_accept(${h}, ${userId}::uuid, ${sessionId}::uuid, ${mfa})`,
      );
      return [...rows][0]?.status;
    };
    /** Someone off every team, with a confirmed factor and an open `join` invite. */
    async function invited(team: "staff" | "admin") {
      const user = await makeUser();
      await withTotp(user.id);
      const values = {
        id: newId(),
        email: user.email.toLowerCase(),
        tokenHash: hash(),
        expiresAt: new Date(Date.now() + 86_400_000),
      };
      if (team === "admin")
        await db()
          .insert(adminInvites)
          .values({ ...values, role: "support" });
      else
        await db()
          .insert(staffInvites)
          .values({ ...values, shopId: (await makeShop()).id, role: "staff", perAwardLimit: 100 });
      return { user, h: values.tokenHash, session: await addSession(user.id) };
    }

    for (const team of ["staff", "admin"] as const) {
      it(`${team}: no factor is enrolled, and only one that predates the reset may accept`, async () => {
        // No reset at all: as before.
        const plain = await invited(team);
        expect(await mark(team, plain.h, plain.user.id, plain.session)).toBe(true);
        expect(await accept(team, plain.h, plain.user.id, plain.session, false)).toBe("accepted");
        // No factor at the reset: neither, not even with a code from one confirmed since.
        const after = await invited(team);
        await usedReset(after.user.id, INSIDE, false);
        expect(await mark(team, after.h, after.user.id, after.session)).toBe(false);
        for (const mfa of [false, true])
          expect(await accept(team, after.h, after.user.id, after.session, mfa)).toBe(
            "password_reset",
          );
        // The factor predates it: they accept with its code, and enrol no other.
        const before = await invited(team);
        await usedReset(before.user.id, INSIDE, true);
        expect(await mark(team, before.h, before.user.id, before.session)).toBe(false);
        expect(await accept(team, before.h, before.user.id, before.session, false)).toBe(
          "needs_sign_in",
        );
        expect(await accept(team, before.h, before.user.id, before.session, true)).toBe("accepted");
        // Over 72 h: as before.
        const later = await invited(team);
        await usedReset(later.user.id, OUTSIDE, false);
        expect(await mark(team, later.h, later.user.id, later.session)).toBe(true);
        expect(await accept(team, later.h, later.user.id, later.session, false)).toBe("accepted");
      });
    }

    for (const team of ["staff", "admin"] as const) {
      it(`${team}: an enrolment or an accept that a reset overtakes waits for it, and is refused`, async () => {
        const a = await invited(team);
        const l = await link(a.user.id);
        let marked: Promise<boolean | undefined> | undefined;
        await db().transaction(async (tx) => {
          await tx.execute(
            sql`SELECT * FROM password_reset_complete(${l.hash}, ${NEW_HASH}, true)`,
          );
          marked = mark(team, a.h, a.user.id, a.session);
          await waits(`%${team}_invite_mark_enrolled(%`, "advisory");
        });
        expect(await marked).toBe(false);

        const b = await invited(team);
        const m = await link(b.user.id);
        let accepted: Promise<string | undefined> | undefined;
        await db().transaction(async (tx) => {
          await tx.execute(
            sql`SELECT * FROM password_reset_complete(${m.hash}, ${NEW_HASH}, true)`,
          );
          // As if they had no second factor when they used it (past the guard: a used row never changes).
          await tx.execute(sql`SET LOCAL session_replication_role = replica`);
          await tx.execute(
            sql`UPDATE password_resets SET factor_confirmed = false WHERE id = ${m.id}::uuid`,
          );
          accepted = accept(team, b.h, b.user.id, b.session, true);
          await waits(`%${team}_invite_accept(%`, "advisory");
        });
        expect(await accepted).toBe("password_reset");
      });
    }

    it("the enrolment gate and the accept say no too, in words the person can act on", async () => {
      const token = randomBytes(32).toString("base64url");
      const user = await makeUser();
      const shop = await makeShop();
      await db()
        .insert(staffInvites)
        .values({
          id: newId(),
          shopId: shop.id,
          email: user.email.toLowerCase(),
          role: "staff",
          perAwardLimit: 100,
          tokenHash: inviteTokenHash(token),
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      const who = { id: user.id, email: user.email };
      expect(await enrolmentInvite(token, who)).not.toBeNull();
      expect(await enrolmentHeld(user.id)).toBe(false);
      await usedReset(user.id, OUTSIDE, false);
      expect(await enrolmentInvite(token, who)).not.toBeNull();
      for (const confirmed of [true, false]) {
        await usedReset(user.id, INSIDE, confirmed);
        expect(await enrolmentInvite(token, who), `${confirmed}`).toBeNull();
        expect(await enrolmentHeld(user.id)).toBe(true);
      }
      // A factor confirmed since the reset doesn't count.
      await withTotp(user.id);
      const session = {
        user: { ...who, name: "Sam", twoFactorEnabled: false },
        session: { id: await addSession(user.id), createdAt: new Date(), mfaVerified: false },
      } as unknown as AuthSession;
      await expect(acceptInvite({ token, session, ip: "local" })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: INVITE_MESSAGES.recentReset,
      });
    });

    it("over HTTP: two-step can't be turned on under an invite, and the answer says why", async () => {
      const token = randomBytes(32).toString("base64url");
      const user = await makeUser();
      await db()
        .insert(staffInvites)
        .values({
          id: newId(),
          shopId: (await makeShop()).id,
          email: user.email.toLowerCase(),
          role: "staff",
          perAwardLimit: 100,
          tokenHash: inviteTokenHash(token),
          expiresAt: new Date(Date.now() + 86_400_000),
        });
      const post = (path: string, body: unknown, cookie = "") =>
        getAuth().handler(
          new Request(`http://localhost:3000/api/auth${path}`, {
            method: "POST",
            headers: {
              origin: "http://localhost:3000",
              "content-type": "application/json",
              cookie,
            },
            body: JSON.stringify(body),
          }),
        );
      const signedIn = await post("/sign-in/email", { email: user.email, password: TEST_PASSWORD });
      const cookie = `${cookieHeaderFrom(signedIn).get("cookie") ?? ""}; moz-invite=${token}`;
      const enable = () => post("/two-factor/enable", { password: TEST_PASSWORD }, cookie);
      await usedReset(user.id, INSIDE, true);
      const refused = await enable();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ message: INVITE_MESSAGES.recentReset });
      await pastTheGuard(
        sql`UPDATE password_resets SET used_at = ${ago(OUTSIDE)} WHERE user_id = ${user.id}::uuid`,
      );
      expect((await enable()).status).toBe(200);
    });

    it("the hold is the strictest of the person's resets in 72 h", async () => {
      const { user } = await member();
      expect(await hold(user.id)).toBeNull();
      await usedReset(user.id, OUTSIDE, false);
      expect(await hold(user.id)).toBeNull();
      await usedReset(user.id, INSIDE, true);
      expect(await hold(user.id)).toBe("confirmed");
      await usedReset(user.id, "1 hour", false);
      expect(await hold(user.id)).toBe("no_factor");
    });
  });
});

describe("[P5-14] password reset: beside an erasure and the invites' sweep", () => {
  const eraseRequest = async (userId: string) => {
    const [r] = await db()
      .insert(dataRequests)
      .values({
        userId,
        kind: "deletion",
        source: "admin",
        requestedBy: (await admin()).user.id,
        status: "pending",
        dueAt: new Date(),
      })
      .returning({ id: dataRequests.id });
    return r?.id ?? "";
  };

  // The other way round can't start: a pending deletion refuses the reset, and asking for one waits for the users row.
  it("an erasure under way: the new password waits, then finds its link ended", async () => {
    const a = await member();
    const l = await link(a.user.id);
    let password: ReturnType<typeof complete> | undefined;
    const request = await eraseRequest(a.user.id);
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT * FROM customer_erase(${request}::uuid)`);
      password = complete(l.hash);
      await waits("%password_reset_complete(%", "advisory");
    });
    expect(await password).toMatchObject({ status: "closed", reason: "revoked" });
    expect(await passwordOf(a.user.id)).toBeUndefined();
  });

  it("the sweep of an ended invite's password takes the account's lock first, so it can't deadlock with a reset", async () => {
    const user = await makeUser();
    await withTotp(user.id);
    const inviteId = newId();
    await db()
      .insert(staffInvites)
      .values({
        id: inviteId,
        shopId: (await makeShop()).id,
        email: user.email.toLowerCase(),
        role: "staff",
        tokenHash: hash(),
        expiresAt: new Date(Date.now() - 60_000),
        credentialUserId: user.id,
      });
    const l = await link(user.id);
    let swept: Promise<boolean> | undefined;
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT * FROM password_reset_complete(${l.hash}, ${NEW_HASH}, false)`);
      swept = sweepInviteCredential(WORKER, { inviteId, userId: user.id, source: "staff" });
      await waits("SELECT pg_advisory_xact_lock(hashtextextended($1%", "advisory");
    });
    expect(await swept).toBe(true);
    expect(await passwordOf(user.id)).toBeUndefined();
  });

  it("[P5-14] an invite re-sent between the sweep's read and its lock keeps its password", async () => {
    const user = await makeUser();
    await withTotp(user.id);
    const inviteId = newId();
    await db()
      .insert(staffInvites)
      .values({
        id: inviteId,
        shopId: (await makeShop()).id,
        email: user.email.toLowerCase(),
        role: "staff",
        tokenHash: hash(),
        expiresAt: new Date(Date.now() + 60_000), // open again: the re-send came first
        credentialUserId: user.id,
      });
    const due = { inviteId, userId: user.id, source: "staff" } as const;
    expect(await sweepInviteCredential(WORKER, due)).toBe(false);
    expect(await passwordOf(user.id)).toBeDefined();
    const [row] = await db().select().from(staffInvites).where(eq(staffInvites.id, inviteId));
    expect(row?.sweptAt).toBeNull(); // still looked at when it ends
  });

  it("a password that goes at that very moment: refused, and nothing is written", async () => {
    const { user } = await member();
    const l = await link(user.id);
    const session = await addSession(user.id);
    let password: ReturnType<typeof complete> | undefined;
    await db().transaction(async (tx) => {
      await tx.delete(accounts).where(eq(accounts.userId, user.id));
      password = complete(l.hash);
      await waits("%password_reset_complete(%", "transactionid");
    });
    expect(await password).toMatchObject({
      status: "refused",
      reason: "no_password",
      user_id: user.id,
    });
    expect(await row(l.id)).toMatchObject({ usedAt: null, revokedAt: null });
    expect(await db().select().from(sessions).where(eq(sessions.id, session))).toHaveLength(1);
  });
});

describe("[P5-14] password reset: the record", () => {
  it("whose link it is never changes, and a used or revoked row never changes again", async () => {
    const { user } = await member();
    const other = (await member()).user;
    const { id } = await open(user.id);
    const set = (what: SQL, target = id) =>
      codeOf(() =>
        db().execute(sql`UPDATE password_resets SET ${what} WHERE id = ${target}::uuid`),
      );
    expect(await set(sql`user_id = ${other.id}::uuid`)).toBe(DENIED);
    expect(await set(sql`channel = 'admin'`)).toBe(DENIED);
    expect(await set(sql`created_at = now() - interval '4 days'`)).toBe(DENIED);
    const l = await link(user.id);
    expect((await complete(l.hash)).status).toBe("completed");
    expect(await set(sql`used_at = used_at - interval '4 days'`, l.id)).toBe(DENIED);
    expect(await set(sql`used_at = NULL, factor_confirmed = NULL`, l.id)).toBe(DENIED);
    expect(await set(sql`revoked_at = NULL`)).toBe(DENIED); // `id` was revoked when `l` was mailed
  });

  it("nobody deletes a row under 30 days, unless its account goes; a deleted sender leaves the row", async () => {
    const { user } = await member();
    const { id } = await open(user.id);
    const del = sql`DELETE FROM password_resets WHERE id = ${id}::uuid`;
    expect(await codeOf(() => dbAs("system").execute(del))).toBe(DENIED);
    expect(await codeOf(() => db().execute(del))).toBe(DENIED);
    await age(id, "29 days 23 hours");
    expect(await codeOf(() => dbAs("system").execute(del))).toBe(DENIED);
    await age(id, "2 hours");
    expect(await codeOf(() => dbAs("system").execute(del))).toBeUndefined();
    expect(await db().select().from(passwordResets).where(eq(passwordResets.id, id))).toHaveLength(
      0,
    );

    await admin(); // the platform keeps an owner
    const sender = await admin();
    const target = await admin("support");
    const sent = await link(target.user.id, sender.scope);
    expect((await complete(sent.hash, true)).status).toBe("completed");
    await db().delete(users).where(eq(users.id, sender.user.id));
    expect(await row(sent.id)).toMatchObject({ channel: "admin", requestedBy: null });
    // As the worker deletes accounts (the demo reset).
    await dbAs("system").delete(users).where(eq(users.id, target.user.id));
    expect(
      await db().select().from(passwordResets).where(eq(passwordResets.id, sent.id)),
    ).toHaveLength(0);
  });

  it("an erasure ends the person's open links and keeps the used ones as they were", async () => {
    const boss = await admin();
    const { user } = await member();
    const used = await link(user.id);
    expect((await complete(used.hash)).status).toBe("completed");
    const waiting = await open(user.id);
    const [request] = await db()
      .insert(dataRequests)
      .values({
        userId: user.id,
        kind: "deletion",
        source: "admin",
        requestedBy: boss.user.id,
        status: "pending",
        dueAt: new Date(),
      })
      .returning({ id: dataRequests.id });
    const [erased] = [
      ...(await withScope(WORKER, (q) =>
        q.execute<{ outcome: string }>(
          sql`SELECT outcome FROM customer_erase(${request?.id ?? ""}::uuid)`,
        ),
      )),
    ];
    expect(erased?.outcome).toBe("erased");
    expect((await row(waiting.id)).revokedAt).not.toBeNull();
    expect(await row(used.id)).toMatchObject({ revokedAt: null, factorConfirmed: true });
    expect((await open(user.id)).status).toBe("unavailable");
    expect(
      await db()
        .select()
        .from(passwordResets)
        .where(
          and(
            eq(passwordResets.userId, user.id),
            isNull(passwordResets.usedAt),
            isNull(passwordResets.revokedAt),
          ),
        ),
    ).toHaveLength(0);
  });
});
