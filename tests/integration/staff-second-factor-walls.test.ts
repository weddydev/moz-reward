import { randomBytes } from "node:crypto";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { inviteAllowsEnrolment } from "@/server/auth/invite-enrolment";
import { hasConfirmedFactor, sessionWall } from "@/server/auth/second-factor-wall";
import type { AuthSession } from "@/server/auth/session";
import { acceptInvite, readInvitePage, startInviteAccount } from "@/server/auth/staff-invite";
import { type AdminScope, mintAdminScope } from "@/server/authz/scope";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { privilegedWithoutTotp } from "@/server/db/demo-seed";
import {
  accounts,
  auditLogs,
  sessions,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { log } from "@/server/log";
import { withScope } from "@/server/repos/_base";
import * as staffRepo from "@/server/repos/staff";
import { inviteTokenHash } from "@/server/security/invite-token";
import { cookieHeaderFrom, TEST_PASSWORD, totpFromUri } from "../fixtures/auth";
import {
  fakeEmail,
  makeAdmin,
  makePlaceholderPasskey,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";

/**
 * P5-14 fu-A-mfareset step B (docs/plans/fu-A-mfareset.md, rules 4 and 5): after a two-step reset the password alone
 * opens nothing. Driven over HTTP through getAuth().handler, as a browser is.
 */
const NEW_PASSWORD = "a-brand-new-password-2026";
const IP = "local";

const pastTheGuard = (change: SQL) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });
// The definer's 24 h caps count the whole database: each test starts with none.
beforeEach(() =>
  pastTheGuard(sql`UPDATE staff_invites SET created_at = created_at - interval '2 days',
    expires_at = expires_at - interval '2 days' WHERE kind = 'reenrol'`),
);

const post = (path: string, body: unknown, cookie = "") =>
  getAuth().handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
const cookieOf = (res: Response) => cookieHeaderFrom(res).get("cookie") ?? "";
const held = (token: string, cookie = "") =>
  [cookie, `moz-invite=${token}`].filter(Boolean).join("; ");
/** Whether an answer hands out a live session cookie (a cleared one has no value). */
const hasSession = (res: Response) =>
  res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c));
const signIn = (email: string, cookie = "", password = TEST_PASSWORD) =>
  post("/sign-in/email", { email, password }, cookie);

const sessionsOf = (userId: string) =>
  db().select().from(sessions).where(eq(sessions.userId, userId));
const factorsOf = (userId: string) =>
  db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
const flagOf = async (userId: string) =>
  (await db().select().from(users).where(eq(users.id, userId)))[0]?.twoFactorEnabled;
const inviteRow = async (id: string) => {
  const [row] = await db().select().from(staffInvites).where(eq(staffInvites.id, id));
  if (!row) throw new Error("no invite row");
  return row;
};
const auditFor = (action: string, entityId: string) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));

async function enrol(cookie: string, token: string) {
  const c = held(token, cookie);
  const enabled = await post("/two-factor/enable", { password: TEST_PASSWORD }, c);
  expect(enabled.status).toBe(200);
  return (await enabled.json()) as { totpURI: string; backupCodes: string[] };
}

/** An active team member with a real password, authenticator and backup codes. */
async function member(role: "owner" | "staff" = "staff") {
  const shop = await makeShop();
  if (role === "staff") await makeStaff(shop.id, (await makeUser()).id, "owner");
  const user = await makeUser({ name: "Sam Staff" });
  // Enrolled in-process before joining (server-side calls are trusted; the walls are for the web).
  const first = await getAuth().api.signInEmail({
    body: { email: user.email, password: TEST_PASSWORD },
    asResponse: true,
  });
  const headers = cookieHeaderFrom(first);
  const enabled = await getAuth().api.enableTwoFactor({
    body: { password: TEST_PASSWORD },
    headers,
  });
  if (enabled.method !== "totp") throw new Error("expected TOTP enrolment");
  await getAuth().api.verifyTOTP({ body: { code: totpFromUri(enabled.totpURI) }, headers });
  const row = await makeStaff(shop.id, user.id, role);
  await db().delete(sessions).where(eq(sessions.userId, user.id));
  return { shop, user, row, totpURI: enabled.totpURI, backupCodes: enabled.backupCodes };
}

async function adminOwner(): Promise<AdminScope> {
  const u = await makeUser({ name: "Ada Admin" });
  await makeAdmin(u.id, "owner");
  return mintAdminScope({ userId: u.id, role: "owner" });
}

async function reset(shopId: string, userId: string) {
  const admin = await adminOwner();
  const token = randomBytes(32).toString("base64url");
  const inviteId = newId();
  const rows = await withScope(admin, (q) =>
    q.execute<{ status: string }>(
      sql`SELECT status FROM admin_reset_staff_second_factor(${shopId}::uuid, ${userId}::uuid, ${inviteId}::uuid, ${inviteTokenHash(token)})`,
    ),
  );
  expect([...rows][0]?.status).toBe("reset");
  return { token, inviteId };
}

/** An open `join` invite of another shop for this address. */
async function joinInvite(email: string) {
  const token = randomBytes(32).toString("base64url");
  const shop = await makeShop();
  await db()
    .insert(staffInvites)
    .values({
      id: newId(),
      shopId: shop.id,
      email: email.toLowerCase(),
      role: "staff",
      perAwardLimit: 100,
      tokenHash: inviteTokenHash(token),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    });
  return token;
}

const asSession = (user: { id: string; email: string }, id: string, mfaVerified = false) =>
  ({
    user: { ...user, name: "Sam Staff", twoFactorEnabled: true },
    session: { id, userId: user.id, createdAt: new Date(), mfaVerified },
  }) as unknown as AuthSession;

/** Waits until `n` statements like `pattern` are waiting for a lock in this database. */
const waitingFor = (pattern: string) =>
  expect
    .poll(async () => {
      const [w] = await db().execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE ${pattern}`);
      return w?.n;
    })
    .toBeGreaterThan(0);

async function nothingLeft(userId: string) {
  expect(await sessionsOf(userId)).toHaveLength(0);
  expect((await factorsOf(userId)).filter((f) => f.verified)).toHaveLength(0);
  expect(await flagOf(userId)).toBe(false);
}

describe("[P5-14] rule 4: after a two-step reset the password alone opens nothing", () => {
  it("no session without the person's own open link: none, another person's, another shop's join, an expired or revoked one", async () => {
    const m = await member();
    const { token, inviteId } = await reset(m.shop.id, m.user.id);
    const other = await member();
    const theirs = await reset(other.shop.id, other.user.id);
    const join = await joinInvite(m.user.email);
    for (const cookie of ["", held(theirs.token), held(join), held("x"), held("x".repeat(43))]) {
      const res = await signIn(m.user.email, cookie);
      expect(res.status, cookie).toBe(403);
      expect(hasSession(res), cookie).toBe(false);
      expect(((await res.json()) as { message: string }).message).toContain("link");
    }
    expect(await sessionsOf(m.user.id)).toHaveLength(0);
    // A wrong password still reads as one, link or not.
    expect((await signIn(m.user.email, "", "wrong-password-123")).status).toBe(401);
    expect((await signIn(m.user.email, held(token), "wrong-password-123")).status).toBe(401);

    await pastTheGuard(
      sql`UPDATE staff_invites SET expires_at = now() - interval '1 second' WHERE id = ${inviteId}::uuid`,
    );
    expect((await signIn(m.user.email, held(token))).status).toBe(403);
    const again = await reset(m.shop.id, m.user.id);
    expect((await signIn(m.user.email, held(token))).status).toBe(403);
    await db()
      .update(staffInvites)
      .set({ revokedAt: new Date() })
      .where(eq(staffInvites.id, again.inviteId));
    expect((await signIn(m.user.email, held(again.token))).status).toBe(403);
    expect(await sessionsOf(m.user.id)).toHaveLength(0);
  });

  it("with the link: a password-only session that enrols and accepts; then password and new code sign in, 0 sessions between", async () => {
    const m = await member();
    const { token, inviteId } = await reset(m.shop.id, m.user.id);
    const first = await signIn(m.user.email, held(token));
    expect(first.status).toBe(200);
    const cookie = cookieOf(first);
    expect((await sessionsOf(m.user.id)).map((s) => s.mfaVerified)).toEqual([false]);

    // No new password until they have enrolled, with or without the link; nor an enrolment without it.
    for (const c of [cookie, held(token, cookie)]) {
      const change = await post(
        "/change-password",
        { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
        c,
      );
      expect(change.status).toBe(403);
    }
    expect((await post("/two-factor/enable", { password: TEST_PASSWORD }, cookie)).status).toBe(
      403,
    );
    const { totpURI } = await enrol(cookie, token);
    expect(
      (await post("/two-factor/verify-totp", { code: totpFromUri(totpURI) }, cookie)).status,
    ).toBe(403);
    // A mistyped code changes nothing: the next try works.
    expect(
      (await post("/two-factor/verify-totp", { code: "000000" }, held(token, cookie))).status,
    ).toBe(401);
    const verified = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(totpURI) },
      held(token, cookie),
    );
    expect(verified.status).toBe(200);
    const [enrolled] = await sessionsOf(m.user.id);
    expect(enrolled?.mfaVerified).toBe(false);
    expect(await inviteRow(inviteId)).toMatchObject({
      enrolledUserId: m.user.id,
      enrolledSessionId: enrolled?.id,
    });
    const [row] = await auditFor("staff.second_factor_enrolled", inviteId);
    expect(row).toMatchObject({ actorId: m.user.id, actorRole: "invitee", entity: "staff_invite" });

    const accepted = await acceptInvite({
      token,
      session: asSession(m.user, enrolled?.id ?? ""),
      ip: IP,
    });
    expect(accepted).toMatchObject({
      team: "shop",
      status: "accepted",
      kind: "reenrol",
      shopId: m.shop.id,
    });
    expect(await sessionsOf(m.user.id)).toHaveLength(0);
    const [done] = await auditFor("staff.second_factor_reenrolled", inviteId);
    expect(done?.meta).toMatchObject({ shopId: m.shop.id, viaEnrolment: true });
    expect(await auditFor("staff.invite_accepted", inviteId)).toHaveLength(0);
    expect(JSON.stringify([row, done])).not.toContain(m.user.email);

    // As everybody with two-step: password, then the new code.
    const challenge = await signIn(m.user.email);
    expect(await challenge.clone().json()).toMatchObject({ twoFactorRedirect: true });
    expect(hasSession(challenge)).toBe(false);
    const old = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(m.totpURI) },
      cookieOf(challenge),
    );
    expect(old.status).toBe(401);
    const oldBackup = await post(
      "/two-factor/verify-backup-code",
      { code: m.backupCodes[0] },
      cookieOf(challenge),
    );
    expect(oldBackup.status).toBe(401);
    const signedIn = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(totpURI) },
      cookieOf(challenge),
    );
    expect(signedIn.status).toBe(200);
    expect((await sessionsOf(m.user.id)).map((s) => s.mfaVerified)).toEqual([true]);
  });

  it("a trusted device and a challenge begun before the reset open nothing after it", async () => {
    const m = await member();
    const challenge = await signIn(m.user.email);
    const trusted = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(m.totpURI), trustDevice: true },
      cookieOf(challenge),
    );
    expect(trusted.status).toBe(200);
    const device = cookieOf(trusted)
      .split("; ")
      .filter((c) => c.includes("trust_device"))
      .join("; ");
    expect(device).not.toBe("");
    expect(hasSession(await signIn(m.user.email, device))).toBe(true);
    const begun = cookieOf(await signIn(m.user.email));
    await reset(m.shop.id, m.user.id);
    expect((await signIn(m.user.email, device)).status).toBe(403);
    for (const [path, code] of [
      ["/two-factor/verify-totp", totpFromUri(m.totpURI)],
      ["/two-factor/verify-backup-code", m.backupCodes[0]],
    ] as const) {
      const res = await post(path, { code }, begun);
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      expect(hasSession(res), path).toBe(false);
    }
    expect(await sessionsOf(m.user.id)).toHaveLength(0);
  });

  it("removed from the team after a reset: the password opens nothing and changes nothing, until another shop invites them", async () => {
    const m = await member();
    const { token } = await reset(m.shop.id, m.user.id);
    const inside = cookieOf(await signIn(m.user.email, held(token)));
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, m.user.id));
    const other = await member();
    const theirs = await joinInvite(other.user.email);
    for (const cookie of ["", held(token), held(theirs), held("x".repeat(43))]) {
      const res = await signIn(m.user.email, cookie);
      expect(res.status, cookie).toBe(403);
      expect(hasSession(res), cookie).toBe(false);
    }
    // Leaving the team ended the session begun under the link; one of another kind changes no password either.
    const change = { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD };
    expect((await post("/change-password", change, inside)).status).toBeGreaterThanOrEqual(400);
    const join = await joinInvite(m.user.email);
    const res = await signIn(m.user.email, held(join));
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    expect((await sessionsOf(m.user.id)).map((s) => s.mfaVerified)).toEqual([false]);
    expect((await post("/change-password", change, held(join, cookie))).status).toBe(403);
    // The invite does what it is for: a new second factor, after which password and code sign them in.
    const { totpURI } = await enrol(cookie, join);
    const verified = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(totpURI) },
      held(join, cookie),
    );
    expect(verified.status).toBe(200);
    const challenge = await signIn(m.user.email);
    expect(challenge.status).toBe(200);
    expect(hasSession(challenge)).toBe(false);
  });

  it("a former member who kept their two-step signs in as before, and so does one without any by a customer's link", async () => {
    const m = await member();
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, m.user.id));
    expect((await signIn(m.user.email)).status).toBe(200);
    const wall = (path: string | undefined, userId: string) =>
      sessionWall(userId, new Headers(), { trusted: false, path });
    expect(await wall("/sign-in/email", m.user.id)).toBe("open");
    await db().delete(twoFactors).where(eq(twoFactors.userId, m.user.id));
    expect(await wall("/sign-in/email", m.user.id)).toBe("refused");
    expect(await wall("/magic-link/verify", m.user.id)).toBe("open");
    expect(await wall("/callback/:id", m.user.id)).toBe("open");
  });

  it("nothing changes for a member who has two-step and no reset, for a password account on no team, or for one who only has a passkey", async () => {
    const m = await member("owner");
    const challenge = await signIn(m.user.email);
    expect(challenge.status).toBe(200);
    const signedIn = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(m.totpURI) },
      cookieOf(challenge),
    );
    expect(signedIn.status).toBe(200);
    const changed = await post(
      "/change-password",
      { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
      cookieOf(signedIn),
    );
    expect(changed.status).toBe(200);

    const alone = await makeUser();
    const res = await signIn(alone.email);
    expect(res.status).toBe(200);
    expect(
      (
        await post(
          "/change-password",
          { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD },
          cookieOf(res),
        )
      ).status,
    ).toBe(200);

    const withKey = await makeUser();
    await makeStaff((await makeShop()).id, withKey.id, "owner");
    await makePlaceholderPasskey(withKey.id);
    expect((await signIn(withKey.email)).status).toBe(200);
  });
});

describe("[P5-14] what counts as a second factor", () => {
  it("only `verified = true`: a row with no answer (NULL, which the library accepts) or false is not one", async () => {
    const m = await member();
    for (const [verified, confirmed] of [
      [true, true],
      [null, false],
      [false, false],
    ] as const) {
      await db().update(twoFactors).set({ verified }).where(eq(twoFactors.userId, m.user.id));
      expect(await hasConfirmedFactor(m.user.id), String(verified)).toBe(confirmed);
    }
    // The library would take the code of a NULL row; the wall still ends that session.
    const begun = cookieOf(await signIn(m.user.email));
    await db().update(twoFactors).set({ verified: null }).where(eq(twoFactors.userId, m.user.id));
    const res = await post("/two-factor/verify-totp", { code: totpFromUri(m.totpURI) }, begun);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(hasSession(res)).toBe(false);
    expect(await sessionsOf(m.user.id)).toHaveLength(0);
  });
});

describe("[P5-14] rule 5: what a `reenrol` link allows", () => {
  it("an active member enrols only under their own `reenrol`, never under a `join`; a factor already there closes it", async () => {
    const m = await member();
    const { token } = await reset(m.shop.id, m.user.id);
    const other = await member();
    const theirs = await reset(other.shop.id, other.user.id);
    const join = await joinInvite(m.user.email);
    const who = { id: m.user.id, email: m.user.email };
    expect(await inviteAllowsEnrolment(token, who)).toBe(true);
    expect(await inviteAllowsEnrolment(theirs.token, who)).toBe(false);
    expect(await inviteAllowsEnrolment(join, who)).toBe(false);
    // Off the team: their `reenrol` is dead, a new shop's `join` is the way back.
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, m.row.id));
    expect(await inviteAllowsEnrolment(token, who)).toBe(false);
    expect(await inviteAllowsEnrolment(join, who)).toBe(true);
    await db().update(shopStaff).set({ active: true }).where(eq(shopStaff.id, m.row.id));
    await db()
      .insert(twoFactors)
      .values({ userId: m.user.id, secret: "unused", backupCodes: "unused", verified: true });
    expect(await inviteAllowsEnrolment(token, who)).toBe(false);
  });

  it("the invite page opens for its target and never sets a password", async () => {
    const m = await member();
    const { token } = await reset(m.shop.id, m.user.id);
    expect((await readInvitePage({ token, session: null, ip: IP })).kind).toBe("sign-in");
    await db().delete(accounts).where(eq(accounts.userId, m.user.id));
    const session = asSession(m.user, newId());
    expect((await readInvitePage({ token, session: null, ip: IP })).kind).toBe("closed");
    expect((await readInvitePage({ token, session, ip: IP })).kind).toBe("closed");
    await expect(
      startInviteAccount({ token, name: "Sam", password: NEW_PASSWORD, session, ip: IP }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await db().select().from(accounts).where(eq(accounts.userId, m.user.id))).toHaveLength(
      0,
    );
  });

  it("a flag left on without a verified factor does not open the enrolment gate", async () => {
    const m = await member();
    const { token, inviteId } = await reset(m.shop.id, m.user.id);
    const cookie = cookieOf(await signIn(m.user.email, held(token)));
    const { totpURI } = await enrol(cookie, token);
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, m.user.id));
    const res = await post("/two-factor/verify-totp", { code: totpFromUri(totpURI) }, cookie);
    expect(res.status).toBe(403);
    expect((await factorsOf(m.user.id)).map((f) => f.verified)).toEqual([false]);
    // With the link it finishes, recorded with the session it was done in.
    const [current] = await sessionsOf(m.user.id);
    expect(
      (await post("/two-factor/verify-totp", { code: totpFromUri(totpURI) }, held(token, cookie)))
        .status,
    ).toBe(200);
    expect((await inviteRow(inviteId)).enrolledSessionId).toBe(current?.id);
  });
});

describe("[P5-14] races: a reset or a revoked link never leaves a factor, a flag or a session", () => {
  async function enrolling() {
    const m = await member();
    const link = await reset(m.shop.id, m.user.id);
    const cookie = cookieOf(await signIn(m.user.email, held(link.token)));
    const { totpURI } = await enrol(cookie, link.token);
    const verify = () =>
      post("/two-factor/verify-totp", { code: totpFromUri(totpURI) }, held(link.token, cookie));
    return { m, link, verify };
  }

  it("the link is revoked while the code is being checked: the enrolment is undone and refused", async () => {
    const { m, link, verify } = await enrolling();
    let answer: Promise<Response> | undefined;
    await db().transaction(async (tx) => {
      await tx
        .update(staffInvites)
        .set({ revokedAt: new Date() })
        .where(eq(staffInvites.id, link.inviteId));
      // Everything but the mark goes through; the mark waits for this row.
      answer = verify();
      await waitingFor("%staff_invite_mark_enrolled%");
    });
    const res = await answer;
    expect(res?.status).toBe(403);
    expect(res && hasSession(res)).toBe(false);
    await nothingLeft(m.user.id);
    expect(await factorsOf(m.user.id)).toHaveLength(0);
    expect(await auditFor("staff.second_factor_enrolled", link.inviteId)).toHaveLength(0);
  });

  it("a second reset lands before the flag is written: no flag, factor or session stays", async () => {
    const { m, verify } = await enrolling();
    let answer: Promise<Response> | undefined;
    let second: Promise<unknown> | undefined;
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${m.user.id}::uuid FOR NO KEY UPDATE`);
      second = reset(m.shop.id, m.user.id);
      await waitingFor("%admin_reset_staff_second_factor%");
      answer = verify();
      await waitingFor('%update "users"%');
    });
    await second;
    const res = await answer;
    expect(res?.status).toBeGreaterThanOrEqual(400);
    expect(res && hasSession(res)).toBe(false);
    await nothingLeft(m.user.id);
  });

  it("an enrolment verify and a reset at the same moment, five times: nothing stays", async () => {
    for (let n = 0; n < 5; n += 1) {
      const { m, verify } = await enrolling();
      const [res] = await Promise.all([verify(), reset(m.shop.id, m.user.id)]);
      expect(res.status).toBeLessThan(500);
      await nothingLeft(m.user.id);
      expect(await sessionsOf(m.user.id)).toHaveLength(0);
    }
  });

  it("the enrolment mark queues behind a reset before it locks the link, so the two never deadlock", async () => {
    const { m, link, verify } = await enrolling();
    let answer: Promise<Response> | undefined;
    await db().transaction(async (tx) => {
      // The reset's first lock (0153 §5).
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`invite_accept:${m.user.id}`}, 0))`,
      );
      answer = verify();
      await waitingFor("%staff_invite_mark_enrolled%");
      // The link's row is still free for the reset to revoke.
      const free = await tx.execute(
        sql`SELECT 1 FROM staff_invites WHERE id = ${link.inviteId}::uuid FOR UPDATE NOWAIT`,
      );
      expect([...free]).toHaveLength(1);
    });
    expect((await answer)?.status).toBe(200);
    expect((await inviteRow(link.inviteId)).enrolledUserId).toBe(m.user.id);
  });

  it("neither the mark nor the undo works: refused, no cookie, and an error that names the account and the link, no address", async () => {
    const { m, link, verify } = await enrolling();
    const errors = vi.spyOn(log(), "error");
    vi.spyOn(staffRepo, "markInviteEnrolled").mockRejectedValueOnce(new Error("no database"));
    vi.spyOn(staffRepo, "undoEnrolment").mockRejectedValueOnce(new Error("no database"));
    try {
      const res = await verify();
      expect(res.status).toBe(403);
      expect(hasSession(res)).toBe(false);
      const said = errors.mock.calls.filter(([, msg]) => String(msg).includes("nor taken back"));
      expect(said).toHaveLength(1);
      expect(said[0]?.[0]).toMatchObject({ userId: m.user.id, inviteId: link.inviteId });
      expect(JSON.stringify(said)).not.toContain(m.user.email);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("an enrolment whose authenticator row can't be named beforehand is refused (it could not be taken back)", async () => {
    const { m, verify } = await enrolling();
    vi.spyOn(staffRepo, "twoFactorId").mockResolvedValueOnce(null);
    try {
      expect((await verify()).status).toBe(403);
    } finally {
      vi.restoreAllMocks();
    }
    expect((await factorsOf(m.user.id)).map((f) => f.verified)).toEqual([false]);
    expect(await flagOf(m.user.id)).toBe(false);
  });

  it("a sign-in in flight during a reset (staff: trusted device; admin: right code) ends without a session", async () => {
    const m = await member();
    const challenge = await signIn(m.user.email);
    const trusted = await post(
      "/two-factor/verify-totp",
      { code: totpFromUri(m.totpURI), trustDevice: true },
      cookieOf(challenge),
    );
    const device = cookieOf(trusted);
    let answer: Promise<Response> | undefined;
    // The reset's work, held open just before it commits: the users row locked, everything deleted.
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${m.user.id}::uuid FOR UPDATE`);
      answer = signIn(m.user.email, device);
      await waitingFor('%insert into "sessions"%');
      await tx.delete(twoFactors).where(eq(twoFactors.userId, m.user.id));
      await tx.delete(sessions).where(eq(sessions.userId, m.user.id));
      await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, m.user.id));
    });
    const res = await answer;
    expect(res?.status).toBe(403);
    expect(res && hasSession(res)).toBe(false);
    expect(await sessionsOf(m.user.id)).toHaveLength(0);

    // An admin of the team, by the same reset pattern (0142's body): the MFA session never outlives the factor.
    const a = await member();
    await db().delete(shopStaff).where(eq(shopStaff.userId, a.user.id));
    await makeAdmin(a.user.id, "support");
    const begun = cookieOf(await signIn(a.user.email));
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${a.user.id}::uuid FOR UPDATE`);
      answer = post("/two-factor/verify-totp", { code: totpFromUri(a.totpURI) }, begun);
      await waitingFor('%insert into "sessions"%');
      await tx.delete(twoFactors).where(eq(twoFactors.userId, a.user.id));
      await tx.delete(sessions).where(eq(sessions.userId, a.user.id));
      await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, a.user.id));
    });
    const adminRes = await answer;
    expect(adminRes?.status).toBe(403);
    expect(adminRes && hasSession(adminRes)).toBe(false);
    expect(await sessionsOf(a.user.id)).toHaveLength(0);
  });
});

describe("[P5-14] the deploy's seed check (C-07)", () => {
  it("passes a person whose latest `reenrol` is unaccepted, open, expired or revoked; still fails without one, or once accepted", async () => {
    const flagged = async (email: string) =>
      (await privilegedWithoutTotp(dbAs("system"))).includes(email);
    const m = await member();
    expect(await flagged(m.user.email)).toBe(false);
    const first = await reset(m.shop.id, m.user.id);
    expect(await flagged(m.user.email)).toBe(false);
    await pastTheGuard(
      sql`UPDATE staff_invites SET expires_at = now() - interval '3 days', created_at = now() - interval '4 days'
        WHERE id = ${first.inviteId}::uuid`,
    );
    expect(await flagged(m.user.email)).toBe(false);
    await db()
      .update(staffInvites)
      .set({ revokedAt: new Date() })
      .where(eq(staffInvites.id, first.inviteId));
    expect(await flagged(m.user.email)).toBe(false);

    // The latest one decides: accepted, so a missing factor is a real problem again.
    const second = await reset(m.shop.id, m.user.id);
    await pastTheGuard(
      sql`UPDATE staff_invites SET accepted_at = now() WHERE id = ${second.inviteId}::uuid`,
    );
    expect(await flagged(m.user.email)).toBe(true);

    // Never reset; and an admin row is never covered by a shop link.
    const bare = await makeUser({ email: fakeEmail("bare") });
    await makeStaff((await makeShop()).id, bare.id, "owner");
    expect(await flagged(bare.email)).toBe(true);
    const admin = await member();
    const link = await reset(admin.shop.id, admin.user.id);
    await db()
      .update(staffInvites)
      .set({ revokedAt: new Date() })
      .where(eq(staffInvites.id, link.inviteId));
    expect(await flagged(admin.user.email)).toBe(false);
    await makeAdmin(admin.user.id, "support");
    expect(await flagged(admin.user.email)).toBe(true);
  });
});
