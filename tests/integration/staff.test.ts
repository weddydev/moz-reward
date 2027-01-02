import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { privilegedKind } from "@/server/auth/privileged";
import type { AuthSession } from "@/server/auth/session";
import { acceptStaffInvite, readInvitePage, startInviteAccount } from "@/server/auth/staff-invite";
import { consumeStepUp, hasStepUp, storeStepUpGrant } from "@/server/auth/step-up";
import { loadPrincipal } from "@/server/authz/principal";
import { mintShopScope, systemScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { privilegedTotpCheck, privilegedWithoutTotp } from "@/server/db/demo-seed";
import {
  accounts,
  auditLogs,
  customerProfiles,
  memberships,
  sessions,
  shops,
  shopStaff,
  staffInvites,
  twoFactors,
  users,
} from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { sweepStaffInvites } from "@/server/jobs/staff-invites-sweep";
import { withScope } from "@/server/repos/_base";
import { clearClosedInviteAddresses } from "@/server/repos/staff";
import { emailKey } from "@/server/security/email-key";
import { inviteTokenHash } from "@/server/security/invite-token";
import { limiterKey, limiterRedis } from "@/server/security/rate-limit";
import {
  changeStaffRole,
  deactivateStaffMember,
  INVITE_LIMITS,
  inviteStaff,
  readStaffPage,
  resendInvite,
  revokeInvite,
  STAFF_MESSAGES,
  transferOwnership,
  updateStaffMember,
} from "@/server/services/staff";
import { cookieHeaderFrom, TEST_PASSWORD, totpFromUri } from "../fixtures/auth";
import {
  fakeEmail,
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeStaff,
  makeUser,
} from "../fixtures/factories";
import { latestEmailTo } from "../support/mailpit";
import type * as NextServer from "next/server";

/**
 * P2-04 staff management (design check 30 Nov, in the P2-04 brief): the database walls of 0042 (no team row
 * without an invite, a shop always keeps an active owner even under concurrent demotions, the owner-only invite
 * table and its guard, C-25 session revocation), the owner's services (invite, re-send, revoke, limits, roles,
 * deactivate, transfer, C-119), the invitee's side (expiry to the minute, single use, account cases, enrolment
 * bound to the invite (C-07), accept), the credential sweep and the staging seed check.
 */
const later = vi.hoisted(() => ({ on: false, work: [] as (() => Promise<void>)[] }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof NextServer>();
  return {
    ...actual,
    after: (work: () => Promise<void>) => {
      if (later.on) later.work.push(work);
      else actual.after(work);
    },
  };
});

const IP = "local";
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const SWEEP = systemScope("P2-04 tests: staff invite sweep");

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

async function messageOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return undefined;
}

async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}

/** The session id each test owner's actions run under (scopes are frozen, so it lives beside them). */
const SESSIONS = new WeakMap<ShopScope, string>();
function sid(scope: ShopScope): string {
  let id = SESSIONS.get(scope);
  if (!id) {
    id = newId();
    SESSIONS.set(scope, id);
  }
  return id;
}

async function ownerOf(shopId: string, name = "Olivia Owner"): Promise<ShopScope> {
  const u = await makeUser({ name });
  await makeStaff(shopId, u.id, "owner");
  return mintShopScope({ userId: u.id, shopId, role: "owner" });
}

async function staffOf(shopId: string, over: Partial<typeof shopStaff.$inferInsert> = {}) {
  const u = await makeUser({ name: "Sam Staff" });
  const row = await makeStaff(shopId, u.id, "staff", over);
  return { user: u, row };
}

const grant = (o: ShopScope, purpose: "staff-role" | "staff-reveal" = "staff-role") =>
  storeStepUpGrant({ sessionId: sid(o), userId: o.userId, shopId: o.shopId, purpose });

function fakeSession(
  u: { id: string; email: string; name?: string },
  over: { mfaVerified?: boolean; createdAt?: Date; id?: string; twoFactorEnabled?: boolean } = {},
): AuthSession {
  return {
    user: {
      id: u.id,
      email: u.email,
      name: u.name ?? "Invitee",
      twoFactorEnabled: over.twoFactorEnabled ?? true,
    },
    session: {
      id: over.id ?? newId(),
      createdAt: over.createdAt ?? new Date(),
      mfaVerified: over.mfaVerified ?? true,
    },
  } as unknown as AuthSession;
}

async function inviteRow(id: string) {
  const [row] = await db().select().from(staffInvites).where(eq(staffInvites.id, id));
  if (!row) throw new Error("no invite row");
  return row;
}

/** Invites `email` and returns the raw token from the delivered email. */
async function invite(
  owner: ShopScope,
  email: string,
  over: Partial<Parameters<typeof inviteStaff>[1]> = {},
): Promise<{ inviteId: string; token: string }> {
  const res = await inviteStaff(owner, {
    email,
    role: "staff",
    perAwardLimit: 150,
    canRevealPhone: false,
    sessionId: sid(owner),
    ip: IP,
    ...over,
  });
  expect(res.emailSent).toBe(true);
  const mail = await latestEmailTo(email);
  const token = /[?&]token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
  if (!token) throw new Error("no token in the invite email");
  return { inviteId: res.inviteId, token };
}

const activeOwners = async (shopId: string) =>
  (
    await db()
      .select({ id: shopStaff.id })
      .from(shopStaff)
      .where(
        and(eq(shopStaff.shopId, shopId), eq(shopStaff.role, "owner"), eq(shopStaff.active, true)),
      )
  ).length;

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

describe("[P2-04] 0042 walls: team rows, last owner, invites, C-25", () => {
  it("the web role can't add or delete team rows, move one, or re-activate one; the owner may edit limits", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const other = await makeUser();
    const { row } = await staffOf(shop.id);
    const run = (q: ReturnType<typeof sql>) => codeOf(() => withScope(owner, (x) => x.execute(q)));
    expect(
      await run(
        sql`INSERT INTO shop_staff (id, shop_id, user_id, role) VALUES (${newId()}, ${shop.id}, ${other.id}, 'staff')`,
      ),
    ).toBe("42501");
    expect(await run(sql`DELETE FROM shop_staff WHERE id = ${row.id}`)).toBe("42501");
    expect(await run(sql`UPDATE shop_staff SET user_id = ${other.id} WHERE id = ${row.id}`)).toBe(
      "42501",
    );
    expect(await run(sql`UPDATE shop_staff SET per_award_limit = 99 WHERE id = ${row.id}`)).toBe(
      undefined,
    );
    expect(await run(sql`UPDATE shop_staff SET active = false WHERE id = ${row.id}`)).toBe(
      undefined,
    );
    expect(await run(sql`UPDATE shop_staff SET active = true WHERE id = ${row.id}`)).toBe("42501");
  });

  it("a shop never loses its last active owner (demote, deactivate, delete); cascades still work", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const [mine] = await db().select().from(shopStaff).where(eq(shopStaff.userId, owner.userId));
    const id = mine?.id ?? "";
    expect(
      await codeOf(() =>
        db()
          .update(shopStaff)
          .set({ role: "staff", perAwardLimit: 10 })
          .where(eq(shopStaff.id, id)),
      ),
    ).toBe("23514");
    expect(
      await codeOf(() => db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, id))),
    ).toBe("23514");
    expect(await codeOf(() => db().delete(shopStaff).where(eq(shopStaff.id, id)))).toBe("23514");
    // The user's own deletion cascades past the wall (erasing a last owner is P2-13's question, CARRIED).
    await db().delete(users).where(eq(users.id, owner.userId));
    const shop2 = await makeShop();
    await ownerOf(shop2.id);
    await db().execute(sql`DELETE FROM shops WHERE id = ${shop2.id}`);
  });

  it.each(["read committed", "repeatable read"] as const)(
    "two owners demoting each other at once under %s: one succeeds, one owner remains",
    async (isolationLevel) => {
      const shop = await makeShop();
      const a = await ownerOf(shop.id, "Owner A");
      const b = await ownerOf(shop.id, "Owner B");
      const demote = (userId: string, waitMs: number) =>
        db().transaction(
          async (tx) => {
            await tx.execute(
              sql`UPDATE shop_staff SET role = 'staff', per_award_limit = 10 WHERE user_id = ${userId} AND shop_id = ${shop.id}`,
            );
            await new Promise((r) => setTimeout(r, waitMs));
          },
          { isolationLevel },
        );
      const results = await Promise.allSettled([demote(a.userId, 300), demote(b.userId, 0)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failed = results.find((r) => r.status === "rejected");
      const reason = (failed as PromiseRejectedResult).reason as { cause?: { code?: string } };
      expect(["23514", "40001", "40P01"]).toContain(reason.cause?.code);
      expect(await activeOwners(shop.id)).toBe(1);
    },
  );

  it("C-25: a password credential added to an existing user ends that user's sessions", async () => {
    const customer = await makeUser({ password: null });
    await addSession(customer.id, false);
    expect(await sessionCount(customer.id)).toBe(1);
    await db().insert(accounts).values({
      userId: customer.id,
      providerId: "credential",
      accountId: customer.id,
      password: "hash",
    });
    expect(await sessionCount(customer.id)).toBe(0);
  });

  it("invites: only the shop's owner reads or writes them; server-owned columns can't be set; the definers are moz_auth only", async () => {
    const shopA = await makeShop();
    const shopB = await makeShop();
    const ownerA = await ownerOf(shopA.id);
    const ownerB = await ownerOf(shopB.id);
    const staffA = await staffOf(shopA.id);
    const { inviteId } = await invite(ownerA, fakeEmail("rls"));
    const count = async (scope: ShopScope) =>
      [
        ...(await withScope(scope, (q) =>
          q.execute(sql`SELECT id FROM staff_invites WHERE id = ${inviteId}`),
        )),
      ].length;
    expect(await count(ownerA)).toBe(1);
    expect(await count(ownerB)).toBe(0);
    expect(
      await count(mintShopScope({ userId: staffA.user.id, shopId: shopA.id, role: "staff" })),
    ).toBe(0);
    expect(
      await codeOf(() =>
        withScope(ownerA, (q) =>
          q.execute(
            sql`INSERT INTO staff_invites (id, shop_id, email, role, per_award_limit, token_hash, expires_at, invited_by, accepted_at)
                VALUES (${newId()}, ${shopA.id}, 'x@test.moz.invalid', 'staff', 5, ${"a".repeat(43)}, now() + interval '7 days', ${ownerA.userId}, now())`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(
      await codeOf(() =>
        withScope(ownerA, (q) =>
          q.execute(
            sql`UPDATE staff_invites SET role = 'owner', per_award_limit = NULL WHERE id = ${inviteId}`,
          ),
        ),
      ),
    ).toBe("42501");
    expect(
      await codeOf(() =>
        withScope(ownerA, (q) => q.execute(sql`DELETE FROM staff_invites WHERE id = ${inviteId}`)),
      ),
    ).toBe("42501");
    expect(
      await codeOf(() =>
        withScope(ownerA, (q) =>
          q.execute(
            sql`SELECT * FROM staff_invite_accept(${"a".repeat(43)}, ${ownerA.userId}::uuid, ${newId()}::uuid, true, ${newId()}::uuid)`,
          ),
        ),
      ),
    ).toBe("42501");
    const [role] = await db().execute<{ rolcanlogin: boolean; rolbypassrls: boolean }>(
      sql`SELECT rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = 'moz_invite'`,
    );
    expect(role).toEqual({ rolcanlogin: false, rolbypassrls: false });
  });
});

describe("[P2-04] owner: invite, re-send, revoke", () => {
  it("stores only the token's hash, emails the link, audits without the address", async () => {
    const shop = await makeShop({ name: "Brew Lab" });
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("invitee");
    const { inviteId, token } = await invite(owner, email);
    const row = await inviteRow(inviteId);
    expect(row.tokenHash).toBe(inviteTokenHash(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(7 * 86_400_000);
    const mail = await latestEmailTo(email);
    expect(mail.subject).toBe("You're invited to join Brew Lab on Moz Rewards");
    expect(mail.text).toContain("/staff/invite?token=");
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.invite"), eq(auditLogs.entityId, inviteId)));
    expect(entry?.actorId).toBe(owner.userId);
    expect(JSON.stringify(entry?.meta)).not.toContain(email);
  });

  it("refuses an active member and a waiting invite; replaces an expired one; the limit must sit inside the cap", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const member = await staffOf(shop.id);
    expect(
      await messageOf(() =>
        inviteStaff(owner, {
          email: member.user.email.toUpperCase(),
          role: "staff",
          perAwardLimit: 10,
          canRevealPhone: false,
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.alreadyOnTeam);
    const email = fakeEmail("twice");
    const first = await invite(owner, email);
    expect(await messageOf(() => invite(owner, email))).toBe(STAFF_MESSAGES.alreadyInvited);
    await db()
      .update(staffInvites)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(staffInvites.id, first.inviteId));
    const second = await invite(owner, email);
    expect((await inviteRow(first.inviteId)).revokedAt).not.toBeNull();
    expect(second.inviteId).not.toBe(first.inviteId);
    for (const perAwardLimit of [0, 501, null]) {
      expect(
        await codeOf(() =>
          inviteStaff(owner, {
            email: fakeEmail("limit"),
            role: "staff",
            perAwardLimit,
            canRevealPhone: false,
            sessionId: sid(owner),
            ip: IP,
          }),
        ),
        String(perAwardLimit),
      ).toBe("VALIDATION");
    }
  });

  it("inviting an owner needs the step-up; nothing is kept without it", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("co-owner");
    const args = {
      email,
      role: "owner" as const,
      perAwardLimit: null,
      canRevealPhone: false,
      sessionId: sid(owner),
      ip: IP,
    };
    expect(await codeOf(() => inviteStaff(owner, args))).toBe("MFA_REQUIRED");
    expect(await db().select().from(staffInvites).where(eq(staffInvites.email, email))).toEqual([]);
    await grant(owner);
    const res = await inviteStaff(owner, args);
    expect((await inviteRow(res.inviteId)).role).toBe("owner");
  });

  it("re-send issues a new token and kills the old link; revoke closes the invite even with the link open", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("resend");
    const first = await invite(owner, email);
    const re = await resendInvite(owner, {
      inviteId: first.inviteId,
      sessionId: undefined,
      ip: IP,
    });
    expect(re.emailSent).toBe(true);
    const mail = await latestEmailTo(email);
    const token2 = /token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? "";
    expect(token2).not.toBe(first.token);
    expect(await readInvitePage({ token: first.token, session: null, ip: IP })).toEqual({
      kind: "closed",
    });
    expect((await readInvitePage({ token: token2, session: null, ip: IP })).kind).toBe("create");
    expect((await inviteRow(first.inviteId)).sendCount).toBe(2);

    await revokeInvite(owner, { inviteId: first.inviteId, ip: IP });
    const invitee = await makeUser({ email });
    await withTotp(invitee.id);
    expect(
      await codeOf(() =>
        acceptStaffInvite({ token: token2, session: fakeSession(invitee), ip: IP }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("[P5-14] an invite that lets staff see phone numbers needs the step-up, sent and sent again", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const send = (email: string) =>
      inviteStaff(owner, {
        email,
        role: "staff",
        perAwardLimit: 150,
        canRevealPhone: true,
        sessionId: sid(owner),
        ip: IP,
      });
    expect(await codeOf(() => send(fakeEmail("reveal-refused")))).toBe("MFA_REQUIRED");
    expect((await readStaffPage(owner)).invites).toEqual([]);
    await grant(owner, "staff-reveal");
    const { inviteId } = await send(fakeEmail("reveal-invite"));
    const before = await inviteRow(inviteId);
    expect(before.canRevealPhone).toBe(true);
    const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    expect(await codeOf(resend)).toBe("MFA_REQUIRED");
    expect(await inviteRow(inviteId)).toEqual(before);
    await grant(owner, "staff-reveal");
    expect((await resend()).emailSent).toBe(true);
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.invite_resent"), eq(auditLogs.entityId, inviteId)));
    expect(entry?.meta).toEqual({ sendCount: 2, role: "staff", revealPermission: true });
  });

  it("[P5-14] a code given for phone numbers makes nobody an owner, and an owner's code shows no phone numbers", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id);
    const at = { staffId: s.row.id, sessionId: sid(owner), ip: IP };
    const send = (role: "owner" | "staff", canRevealPhone: boolean) =>
      inviteStaff(owner, {
        email: fakeEmail("purpose"),
        role,
        perAwardLimit: role === "staff" ? 150 : null,
        canRevealPhone,
        sessionId: sid(owner),
        ip: IP,
      });
    await grant(owner, "staff-reveal");
    // The permission is ignored for an owner, so asking for both still takes the owner's own code.
    expect(await codeOf(() => send("owner", true))).toBe("MFA_REQUIRED");
    expect(await codeOf(() => transferOwnership(owner, at))).toBe("MFA_REQUIRED");
    expect(
      await codeOf(() => changeStaffRole(owner, { ...at, role: "owner", perAwardLimit: null })),
    ).toBe("MFA_REQUIRED");
    // None of them used it up: it still does what it was given for.
    await updateStaffMember(owner, { ...at, perAwardLimit: 80, canRevealPhone: true });

    await grant(owner);
    expect(await codeOf(() => send("staff", true))).toBe("MFA_REQUIRED");
    expect((await readStaffPage(owner)).invites).toEqual([]);
    const { inviteId } = await send("owner", true);
    expect(await inviteRow(inviteId)).toMatchObject({ role: "owner", canRevealPhone: false });
  });

  it("[P2-04] re-sending an owner invite needs the step-up; without it the old link and its expiry stay as they were", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    await grant(owner);
    const { inviteId } = await inviteStaff(owner, {
      email: fakeEmail("co-owner-resend"),
      role: "owner",
      perAwardLimit: null,
      canRevealPhone: false,
      sessionId: sid(owner),
      ip: IP,
    });
    const expired = new Date(Date.now() - 60_000);
    await db()
      .update(staffInvites)
      .set({ expiresAt: expired })
      .where(eq(staffInvites.id, inviteId));
    const before = await inviteRow(inviteId);
    const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    expect(await codeOf(resend)).toBe("MFA_REQUIRED");
    expect(await inviteRow(inviteId)).toEqual(before);
    await grant(owner);
    expect((await resend()).emailSent).toBe(true);
    const after = await inviteRow(inviteId);
    expect(after.sendCount).toBe(2);
    expect(after.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  /** How many of today's invites the shop and the address have used. */
  const counted = async (shopId: string, email: string) => ({
    shop: await limiterRedis().zcard(limiterKey(`staff-invite:shop:${shopId}`)),
    address: await limiterRedis().zcard(
      limiterKey(`staff-invite:address:${shopId}:${emailKey(email)}`),
    ),
  });
  const NONE = { shop: 0, address: 0 };

  it.each([
    ["an owner", "owner", false, "staff-role"],
    ["staff who see phone numbers", "staff", true, "staff-reveal"],
  ] as const)(
    "[P5-14] inviting %s: a try without a fresh code uses up none of today's invites; one with a code counts",
    async (_who, role, canRevealPhone, purpose) => {
      const shop = await makeShop();
      const owner = await ownerOf(shop.id);
      const email = fakeEmail("invite-count");
      const send = () =>
        inviteStaff(owner, {
          email,
          role,
          perAwardLimit: role === "staff" ? 150 : null,
          canRevealPhone,
          sessionId: sid(owner),
          ip: IP,
        });
      for (let i = 0; i <= INVITE_LIMITS.perAddress.max; i++) {
        expect(await codeOf(send)).toBe("MFA_REQUIRED");
      }
      const noSession = { email, role, perAwardLimit: null, canRevealPhone, ip: IP };
      expect(await codeOf(() => inviteStaff(owner, { ...noSession, sessionId: undefined }))).toBe(
        "REAUTH_REQUIRED",
      );
      // A code for the other purpose, another session, another shop or another owner is no code here.
      const other = await ownerOf(shop.id);
      const target = { sessionId: sid(owner), userId: owner.userId, shopId: shop.id, purpose };
      await grant(owner, purpose === "staff-role" ? "staff-reveal" : "staff-role");
      await storeStepUpGrant({ ...target, sessionId: newId() });
      await storeStepUpGrant({ ...target, shopId: (await makeShop()).id });
      await storeStepUpGrant({ ...target, userId: other.userId });
      expect(await codeOf(send)).toBe("MFA_REQUIRED");
      expect(await counted(shop.id, email)).toEqual(NONE);
      expect((await readStaffPage(owner)).invites).toEqual([]);

      await grant(owner, purpose);
      const { inviteId, emailSent } = await send();
      expect(emailSent).toBe(true);
      expect(await counted(shop.id, email)).toEqual({ shop: 1, address: 1 });

      // Sending it again: the same.
      const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
      for (let i = 0; i <= INVITE_LIMITS.perAddress.max; i++) {
        expect(await codeOf(resend)).toBe("MFA_REQUIRED");
      }
      expect(
        await codeOf(() => resendInvite(owner, { inviteId, sessionId: undefined, ip: IP })),
      ).toBe("REAUTH_REQUIRED");
      expect(await counted(shop.id, email)).toEqual({ shop: 1, address: 1 });
      await grant(owner, purpose);
      expect((await resend()).emailSent).toBe(true);
      expect(await counted(shop.id, email)).toEqual({ shop: 2, address: 2 });
    },
  );

  it("[P5-14] with a fresh code every time, the address's and the shop's limits still refuse at their number, and the code stays", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("invite-limit");
    const send = (to: string) =>
      inviteStaff(owner, {
        email: to,
        role: "owner",
        perAwardLimit: null,
        canRevealPhone: false,
        sessionId: sid(owner),
        ip: IP,
      });
    await grant(owner);
    const { inviteId } = await send(email);
    const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    for (let i = 1; i < INVITE_LIMITS.perAddress.max; i++) {
      await grant(owner);
      await resend();
    }
    const before = await inviteRow(inviteId);
    expect(before.sendCount).toBe(INVITE_LIMITS.perAddress.max);
    await grant(owner);
    expect(await codeOf(resend)).toBe("RATE_LIMITED");
    expect(await inviteRow(inviteId)).toEqual(before);
    // The refused one left the code unused. The shop's own limit, with all but one of today's invites gone:
    const key = limiterKey(`staff-invite:shop:${shop.id}`);
    const now = Date.now();
    for (let n = await limiterRedis().zcard(key); n < INVITE_LIMITS.perShop.max - 1; n++) {
      await limiterRedis().zadd(key, now, newId());
    }
    expect((await send(fakeEmail("last-today"))).emailSent).toBe(true);
    await grant(owner);
    expect(await codeOf(() => send(fakeEmail("one-too-many")))).toBe("RATE_LIMITED");
  });

  it("[P5-14] a look at the code leaves it as it was; a plain staff invite never looks", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const target = { sessionId: sid(owner), userId: owner.userId, shopId: shop.id };
    const key = limiterKey(
      `stepup:${target.sessionId}:${target.userId}:${target.shopId}:staff-role`,
    );
    expect(await hasStepUp({ ...target, purpose: "staff-role" })).toBe(false);
    await grant(owner);
    await limiterRedis().expire(key, 60);
    expect(await hasStepUp({ ...target, purpose: "staff-role" })).toBe(true);
    expect(await hasStepUp({ ...target, purpose: "staff-reveal" })).toBe(false);
    expect(await limiterRedis().ttl(key)).toBeLessThanOrEqual(60);
    expect(await consumeStepUp({ ...target, purpose: "staff-role" })).toBe(true);
    expect(await hasStepUp({ ...target, purpose: "staff-role" })).toBe(false);

    const look = vi.spyOn(limiterRedis(), "exists");
    onTestFinished(() => {
      look.mockRestore();
    });
    const { inviteId } = await invite(owner, fakeEmail("plain-staff"), { sessionId: undefined });
    await resendInvite(owner, { inviteId, sessionId: undefined, ip: IP });
    expect(look).not.toHaveBeenCalled();
  });

  it("[P5-14] two re-sends at once on one code: both count, one goes out", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("invite-twice");
    await grant(owner);
    const { inviteId } = await invite(owner, email, { role: "owner", perAwardLimit: null });
    await grant(owner);
    const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    // Both have looked at the code before either uses it up.
    const redis = limiterRedis();
    const exists = redis.exists.bind(redis) as (key: string) => Promise<number>;
    let looked = 0;
    let bothLooked = (): void => undefined;
    const both = new Promise<void>((resolve) => (bothLooked = resolve));
    const spy = vi.spyOn(redis, "exists").mockImplementation((async (key: string) => {
      const n = await exists(key);
      if (++looked === 2) bothLooked();
      await both;
      return n;
    }) as unknown as typeof redis.exists);
    onTestFinished(() => {
      spy.mockRestore();
    });
    const codes = await Promise.all([codeOf(resend), codeOf(resend)]);
    expect(codes.filter((c) => c === undefined)).toHaveLength(1);
    expect(codes).toContain("MFA_REQUIRED");
    expect((await inviteRow(inviteId)).sendCount).toBe(2);
    expect(await counted(shop.id, email)).toEqual({ shop: 3, address: 3 });
  });

  it("[P5-14] Redis down while looking at the code: refused, nothing counted, kept or used up", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("invite-redis-down");
    const send = () =>
      inviteStaff(owner, {
        email,
        role: "owner",
        perAwardLimit: null,
        canRevealPhone: false,
        sessionId: sid(owner),
        ip: IP,
      });
    await grant(owner);
    const spy = vi.spyOn(limiterRedis(), "exists").mockRejectedValue(new Error("redis down"));
    onTestFinished(() => {
      spy.mockRestore();
    });
    expect(await codeOf(send)).toBe("UNAVAILABLE");
    expect(await counted(shop.id, email)).toEqual(NONE);
    expect((await readStaffPage(owner)).invites).toEqual([]);
    spy.mockRestore();
    const { inviteId } = await send();
    await grant(owner);
    const before = await inviteRow(inviteId);
    vi.spyOn(limiterRedis(), "exists").mockRejectedValueOnce(new Error("redis down"));
    const resend = () => resendInvite(owner, { inviteId, sessionId: sid(owner), ip: IP });
    expect(await codeOf(resend)).toBe("UNAVAILABLE");
    expect(await inviteRow(inviteId)).toEqual(before);
    expect(await counted(shop.id, email)).toEqual({ shop: 1, address: 1 });
  });

  it("an owner can't touch another shop's invites or team", async () => {
    const shopA = await makeShop();
    const shopB = await makeShop();
    const ownerA = await ownerOf(shopA.id);
    const ownerB = await ownerOf(shopB.id);
    const { inviteId } = await invite(ownerA, fakeEmail("cross"));
    const staffA = await staffOf(shopA.id);
    expect(await codeOf(() => revokeInvite(ownerB, { inviteId, ip: IP }))).toBe("NOT_FOUND");
    expect(
      await codeOf(() => resendInvite(ownerB, { inviteId, sessionId: sid(ownerB), ip: IP })),
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(() =>
        updateStaffMember(ownerB, {
          staffId: staffA.row.id,
          perAwardLimit: 5,
          canRevealPhone: true,
          ip: IP,
        }),
      ),
    ).toBe("NOT_FOUND");
    await grant(ownerB);
    expect(
      await codeOf(() =>
        deactivateStaffMember(ownerB, { staffId: staffA.row.id, sessionId: sid(ownerB), ip: IP }),
      ),
    ).toBe("NOT_FOUND");
    const page = await readStaffPage(ownerB);
    expect(page.team.map((m) => m.userId)).toEqual([ownerB.userId]);
    expect(page.invites).toEqual([]);
  });
});

describe("[P2-04] owner: team changes", () => {
  it("C-119: the owner turns phone reveal on and off per member; audited; read fresh on the next use", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id);
    const on = {
      staffId: s.row.id,
      perAwardLimit: 80,
      canRevealPhone: true,
      sessionId: sid(owner),
      ip: IP,
    };
    // P5-14 (FOLLOWUPS 105): turning it on needs the owner's fresh code; without one nothing of the change is kept.
    expect(await codeOf(() => updateStaffMember(owner, on))).toBe("MFA_REQUIRED");
    expect(await codeOf(() => updateStaffMember(owner, { ...on, sessionId: undefined }))).toBe(
      "REAUTH_REQUIRED",
    );
    const [kept] = await db().select().from(shopStaff).where(eq(shopStaff.id, s.row.id));
    expect(kept).toMatchObject({
      perAwardLimit: s.row.perAwardLimit,
      canRevealPhone: false,
    });
    await grant(owner, "staff-reveal");
    await updateStaffMember(owner, on);
    // Already on: a new limit asks for no code (the grant above was used up).
    await updateStaffMember(owner, on);
    const [row] = await db().select().from(shopStaff).where(eq(shopStaff.id, s.row.id));
    expect(row).toMatchObject({ perAwardLimit: 80, canRevealPhone: true });
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.updated"), eq(auditLogs.entityId, s.row.id)));
    expect(entry?.meta).toMatchObject({ revealPermission: { from: false, to: true } });
    // The reveal definer reads can_reveal_phone itself (0040), so the change applies on the next reveal.
    const [visible] = await db().execute<{ ok: boolean }>(
      sql`SELECT can_reveal_phone AS ok FROM shop_staff WHERE id = ${s.row.id}`,
    );
    expect(visible?.ok).toBe(true);
    await updateStaffMember(owner, {
      staffId: s.row.id,
      perAwardLimit: 80,
      canRevealPhone: false,
      ip: IP,
    });
    expect(
      await codeOf(() =>
        updateStaffMember(owner, {
          staffId: s.row.id,
          perAwardLimit: 501,
          canRevealPhone: false,
          ip: IP,
        }),
      ),
    ).toBe("VALIDATION");
  });

  it("deactivating ends the member's sessions at once; not yourself; an owner needs the step-up; the last owner stays", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id);
    await addSession(s.user.id);
    await deactivateStaffMember(owner, { staffId: s.row.id, sessionId: sid(owner), ip: IP });
    expect(await sessionCount(s.user.id)).toBe(0);
    const principal = await loadPrincipal({
      userId: s.user.id,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    expect(principal.shopRoles).toEqual([]);

    const [mine] = await db().select().from(shopStaff).where(eq(shopStaff.userId, owner.userId));
    expect(
      await messageOf(() =>
        deactivateStaffMember(owner, { staffId: mine?.id ?? "", sessionId: sid(owner), ip: IP }),
      ),
    ).toBe(STAFF_MESSAGES.notSelf);

    const coOwner = await ownerOf(shop.id, "Co Owner");
    const [co] = await db().select().from(shopStaff).where(eq(shopStaff.userId, coOwner.userId));
    expect(
      await codeOf(() =>
        deactivateStaffMember(owner, { staffId: co?.id ?? "", sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    expect(await activeOwners(shop.id)).toBe(2);
    await grant(owner);
    await deactivateStaffMember(owner, { staffId: co?.id ?? "", sessionId: sid(owner), ip: IP });
    expect(await activeOwners(shop.id)).toBe(1);
  });

  it("role changes need the step-up; demoting the last owner is refused with a clear message", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id);
    const promote = () =>
      changeStaffRole(owner, {
        staffId: s.row.id,
        role: "owner",
        perAwardLimit: null,
        sessionId: sid(owner),
        ip: IP,
      });
    expect(await codeOf(promote)).toBe("MFA_REQUIRED");
    await grant(owner);
    await promote();
    expect(await activeOwners(shop.id)).toBe(2);
    // P2-15 audit checklist: one "staff.role_changed" row by the owner, no PII in meta.
    const changed = await db()
      .select({ actorId: auditLogs.actorId, meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.role_changed"), eq(auditLogs.entityId, s.row.id)));
    expect(changed).toEqual([
      { actorId: owner.userId, meta: { from: "staff", to: "owner", perAwardLimit: null } },
    ]);
    const [mine] = await db().select().from(shopStaff).where(eq(shopStaff.userId, owner.userId));
    await grant(owner);
    await changeStaffRole(owner, {
      staffId: mine?.id ?? "",
      role: "staff",
      perAwardLimit: 50,
      sessionId: sid(owner),
      ip: IP,
    });
    const sole = mintShopScope({ userId: s.user.id, shopId: shop.id, role: "owner" });
    await grant(sole);
    expect(
      await messageOf(() =>
        changeStaffRole(sole, {
          staffId: s.row.id,
          role: "staff",
          perAwardLimit: 50,
          sessionId: sid(sole),
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.lastOwner);
    expect(await activeOwners(shop.id)).toBe(1);
  });

  it("transfer needs the step-up and leaves exactly one owner, the old one as staff at the cap; both signed out", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id, { canRevealPhone: true });
    await addSession(owner.userId);
    await addSession(s.user.id);
    expect(
      await codeOf(() =>
        transferOwnership(owner, { staffId: s.row.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe("MFA_REQUIRED");
    await grant(owner);
    await transferOwnership(owner, { staffId: s.row.id, sessionId: sid(owner), ip: IP });
    const team = await db().select().from(shopStaff).where(eq(shopStaff.shopId, shop.id));
    expect(team.filter((m) => m.role === "owner").map((m) => m.userId)).toEqual([s.user.id]);
    expect(team.find((m) => m.userId === owner.userId)).toMatchObject({
      role: "staff",
      perAwardLimit: 500,
      canRevealPhone: false,
      active: true,
    });
    expect(await sessionCount(owner.userId)).toBe(0);
    expect(await sessionCount(s.user.id)).toBe(0);
    // P2-15 audit checklist: one "staff.ownership_transferred" row by the old owner.
    const moved = await db()
      .select({ actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "staff.ownership_transferred"), eq(auditLogs.entityId, s.row.id)),
      );
    expect(moved).toEqual([{ actorId: owner.userId }]);
  });

  it("every owner service refuses a staff scope; deactivated members, owners and same-role changes get clear refusals", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const s = await staffOf(shop.id);
    const gone = await staffOf(shop.id, { active: false });
    const asStaff = mintShopScope({ userId: s.user.id, shopId: shop.id, role: "staff" });
    const [ownerRow] = await db()
      .select({ id: shopStaff.id })
      .from(shopStaff)
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.userId, owner.userId)));
    const ownerStaffId = ownerRow?.id ?? "";
    const { inviteId } = await invite(owner, fakeEmail("guarded"));

    const refusals = await Promise.all([
      codeOf(() => readStaffPage(asStaff)),
      codeOf(() =>
        inviteStaff(asStaff, {
          email: fakeEmail("nope"),
          role: "staff",
          perAwardLimit: 100,
          canRevealPhone: false,
          sessionId: sid(asStaff),
          ip: IP,
        }),
      ),
      codeOf(() => resendInvite(asStaff, { inviteId, sessionId: sid(asStaff), ip: IP })),
      codeOf(() => revokeInvite(asStaff, { inviteId, ip: IP })),
      codeOf(() =>
        updateStaffMember(asStaff, {
          staffId: s.row.id,
          perAwardLimit: 100,
          canRevealPhone: false,
          ip: IP,
        }),
      ),
      codeOf(() =>
        changeStaffRole(asStaff, {
          staffId: s.row.id,
          role: "owner",
          perAwardLimit: null,
          sessionId: sid(asStaff),
          ip: IP,
        }),
      ),
      codeOf(() =>
        deactivateStaffMember(asStaff, { staffId: s.row.id, sessionId: sid(asStaff), ip: IP }),
      ),
      codeOf(() =>
        transferOwnership(asStaff, { staffId: s.row.id, sessionId: sid(asStaff), ip: IP }),
      ),
    ]);
    expect(refusals).toEqual(Array(8).fill("FORBIDDEN"));

    // A scope that claims "owner" for someone whose team row says staff can't hand the shop over: RLS hides the
    // team rows from them, so the target isn't found and nothing changes.
    const claimed = mintShopScope({ userId: s.user.id, shopId: shop.id, role: "owner" });
    const other = await staffOf(shop.id);
    await grant(claimed);
    expect(
      await messageOf(() =>
        transferOwnership(claimed, { staffId: other.row.id, sessionId: sid(claimed), ip: IP }),
      ),
    ).toBe(STAFF_MESSAGES.transferTarget);
    const owners = await db()
      .select({ userId: shopStaff.userId })
      .from(shopStaff)
      .where(and(eq(shopStaff.shopId, shop.id), eq(shopStaff.role, "owner")));
    expect(owners).toEqual([{ userId: owner.userId }]);

    // Deactivated members: no limit change, no role change, no second deactivation.
    expect(
      await messageOf(() =>
        updateStaffMember(owner, {
          staffId: gone.row.id,
          perAwardLimit: 100,
          canRevealPhone: false,
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.inactive);
    expect(
      await messageOf(() =>
        changeStaffRole(owner, {
          staffId: gone.row.id,
          role: "owner",
          perAwardLimit: null,
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.inactive);
    expect(
      await messageOf(() =>
        deactivateStaffMember(owner, { staffId: gone.row.id, sessionId: sid(owner), ip: IP }),
      ),
    ).toBe(STAFF_MESSAGES.inactive);
    // Owners carry no award limit; a change to the role they already have is refused.
    expect(
      await messageOf(() =>
        updateStaffMember(owner, {
          staffId: ownerStaffId,
          perAwardLimit: 100,
          canRevealPhone: false,
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.ownerNoLimit);
    expect(
      await messageOf(() =>
        changeStaffRole(owner, {
          staffId: s.row.id,
          role: "staff",
          perAwardLimit: 100,
          sessionId: sid(owner),
          ip: IP,
        }),
      ),
    ).toBe(STAFF_MESSAGES.sameRole);
    // A role change from a request with no session id asks to sign in again; nothing is kept.
    expect(
      await codeOf(() =>
        changeStaffRole(owner, {
          staffId: s.row.id,
          role: "owner",
          perAwardLimit: null,
          sessionId: undefined,
          ip: IP,
        }),
      ),
    ).toBe("REAUTH_REQUIRED");
    const [still] = await db().select().from(shopStaff).where(eq(shopStaff.id, s.row.id));
    expect(still).toMatchObject({ role: "staff", active: true });
  });
});

describe("[P2-04] invitee: expiry, single use, account cases, accept", () => {
  it("accepts at day 7 − 1 min and refuses at day 7 + 1 min", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    for (const [offsetMs, ok] of [
      [60_000, true],
      [-60_000, false],
    ] as const) {
      const email = fakeEmail("expiry");
      const { inviteId, token } = await invite(owner, email);
      await db()
        .update(staffInvites)
        .set({ expiresAt: new Date(Date.now() + offsetMs) })
        .where(eq(staffInvites.id, inviteId));
      const u = await makeUser({ email });
      await withTotp(u.id);
      const res = await codeOf(() => acceptStaffInvite({ token, session: fakeSession(u), ip: IP }));
      expect(res, String(offsetMs)).toBe(ok ? undefined : "NOT_FOUND");
    }
  });

  it("is single use, needs the invited address, a verified authenticator and an MFA session (or its own enrolment session)", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("accept");
    const { inviteId, token } = await invite(owner, email);
    const stranger = await makeUser();
    await withTotp(stranger.id);
    expect(
      await codeOf(() => acceptStaffInvite({ token, session: fakeSession(stranger), ip: IP })),
    ).toBe("FORBIDDEN");
    const u = await makeUser({ email });
    expect(await codeOf(() => acceptStaffInvite({ token, session: fakeSession(u), ip: IP }))).toBe(
      "MFA_REQUIRED",
    );
    await withTotp(u.id);
    const passwordOnly = fakeSession(u, { mfaVerified: false });
    expect(await codeOf(() => acceptStaffInvite({ token, session: passwordOnly, ip: IP }))).toBe(
      "REAUTH_REQUIRED",
    );
    // The enrolment mark binds one session for an hour.
    await db()
      .update(staffInvites)
      .set({ enrolledUserId: u.id, enrolledSessionId: newId(), enrolledAt: new Date() })
      .where(eq(staffInvites.id, inviteId));
    expect(await codeOf(() => acceptStaffInvite({ token, session: passwordOnly, ip: IP }))).toBe(
      "REAUTH_REQUIRED",
    );
    await db()
      .update(staffInvites)
      .set({
        enrolledSessionId: passwordOnly.session.id,
        enrolledAt: new Date(Date.now() - 3_700_000),
      })
      .where(eq(staffInvites.id, inviteId));
    expect(await codeOf(() => acceptStaffInvite({ token, session: passwordOnly, ip: IP }))).toBe(
      "REAUTH_REQUIRED",
    );
    await db()
      .update(staffInvites)
      .set({ enrolledAt: new Date() })
      .where(eq(staffInvites.id, inviteId));
    await addSession(u.id);
    const res = await acceptStaffInvite({ token, session: passwordOnly, ip: IP });
    expect(res).toEqual({ team: "shop", status: "accepted", kind: "join", shopId: shop.id });
    expect(await sessionCount(u.id)).toBe(0); // 0006: joining ends every session
    const [row] = await db().select().from(shopStaff).where(eq(shopStaff.userId, u.id));
    expect(row).toMatchObject({
      role: "staff",
      perAwardLimit: 150,
      active: true,
      invitedBy: owner.userId,
    });
    expect(await codeOf(() => acceptStaffInvite({ token, session: fakeSession(u), ip: IP }))).toBe(
      "NOT_FOUND",
    );
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "staff.invite_accepted"), eq(auditLogs.entityId, inviteId)));
    expect(entry?.actorId).toBe(u.id);
  });

  it("a customer keeps their customer data; staff of another shop gets a second membership; a former member comes back", async () => {
    const shopA = await makeShop();
    const shopB = await makeShop();
    const ownerA = await ownerOf(shopA.id);
    const customer = await makeUser({ password: null });
    await makeCustomerProfile(customer.id);
    await makeMembership(customer.id, shopB.id);
    await withTotp(customer.id);
    const c = await invite(ownerA, customer.email);
    await acceptStaffInvite({ token: c.token, session: fakeSession(customer), ip: IP });
    expect(
      await db().select().from(customerProfiles).where(eq(customerProfiles.userId, customer.id)),
    ).toHaveLength(1);
    expect(
      await db().select().from(memberships).where(eq(memberships.userId, customer.id)),
    ).toHaveLength(1);

    const elsewhere = await staffOf(shopB.id);
    await withTotp(elsewhere.user.id);
    const e = await invite(ownerA, elsewhere.user.email);
    await acceptStaffInvite({ token: e.token, session: fakeSession(elsewhere.user), ip: IP });
    expect(
      await db().select().from(shopStaff).where(eq(shopStaff.userId, elsewhere.user.id)),
    ).toHaveLength(2);

    const former = await staffOf(shopA.id);
    await deactivateStaffMember(ownerA, { staffId: former.row.id, sessionId: sid(ownerA), ip: IP });
    await withTotp(former.user.id);
    const f = await invite(ownerA, former.user.email, { perAwardLimit: 42 });
    await acceptStaffInvite({ token: f.token, session: fakeSession(former.user), ip: IP });
    const [back] = await db().select().from(shopStaff).where(eq(shopStaff.id, former.row.id));
    expect(back).toMatchObject({ active: true, perAwardLimit: 42 });

    const again = await staffOf(shopA.id);
    await withTotp(again.user.id);
    const dup = await invite(ownerA, fakeEmail("dup"));
    await db()
      .update(staffInvites)
      .set({ email: again.user.email })
      .where(eq(staffInvites.id, dup.inviteId));
    expect(
      await acceptStaffInvite({ token: dup.token, session: fakeSession(again.user), ip: IP }),
    ).toEqual({
      team: "shop",
      status: "already_member",
      kind: "join",
      shopId: shopA.id,
    });
    // P5-14: that answer uses up the link, and the team row keeps its role and limit.
    const used = await inviteRow(dup.inviteId);
    expect(used.acceptedBy).toBe(again.user.id);
    expect(used.acceptedAt).toBeInstanceOf(Date);
    const [same] = await db().select().from(shopStaff).where(eq(shopStaff.id, again.row.id));
    expect(same).toEqual(again.row);
    expect(await readInvitePage({ token: dup.token, session: null, ip: IP })).toEqual({
      kind: "closed",
    });
    expect(
      await codeOf(() =>
        acceptStaffInvite({ token: dup.token, session: fakeSession(again.user), ip: IP }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("an admin account can't use an invite; the page shows it as closed", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const admin = await makeUser();
    await makeAdmin(admin.id, "support");
    await withTotp(admin.id);
    const { token } = await invite(owner, admin.email);
    expect(await readInvitePage({ token, session: null, ip: IP })).toEqual({ kind: "closed" });
    expect(
      await codeOf(() => acceptStaffInvite({ token, session: fakeSession(admin), ip: IP })),
    ).toBe("FORBIDDEN");
  });

  it("page states: create, verify-email (stale customer session), set-password (fresh), sign-in, other account", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const fresh = fakeEmail("new");
    const t1 = (await invite(owner, fresh)).token;
    expect((await readInvitePage({ token: t1, session: null, ip: IP })).kind).toBe("create");
    const someone = await makeUser();
    expect((await readInvitePage({ token: t1, session: fakeSession(someone), ip: IP })).kind).toBe(
      "other-account",
    );
    const customer = await makeUser({ password: null });
    const t2 = (await invite(owner, customer.email)).token;
    const stale = fakeSession(customer, { createdAt: new Date(Date.now() - 16 * 60_000) });
    expect((await readInvitePage({ token: t2, session: stale, ip: IP })).kind).toBe("verify-email");
    expect((await readInvitePage({ token: t2, session: fakeSession(customer), ip: IP })).kind).toBe(
      "set-password",
    );
    const staffer = await makeUser();
    const t3 = (await invite(owner, staffer.email)).token;
    expect((await readInvitePage({ token: t3, session: null, ip: IP })).kind).toBe("sign-in");
    expect((await readInvitePage({ token: t3, session: fakeSession(staffer), ip: IP })).kind).toBe(
      "join",
    );
    expect((await readInvitePage({ token: "x".repeat(43), session: null, ip: IP })).kind).toBe(
      "closed",
    );
  });

  it("[P5-14] W3: while the site is private an invited team member who isn't on the allow list gets an account", async () => {
    vi.stubEnv("SITE_ACCESS", "private");
    vi.stubEnv("ACCESS_ALLOWLIST", "nobody@test.moz.invalid");
    onTestFinished(() => void vi.unstubAllEnvs());
    const shop = await makeShop();
    const email = fakeEmail("w3-staff");
    const { token } = await invite(await ownerOf(shop.id), email);
    expect(
      await startInviteAccount({
        token,
        name: "Nia",
        password: TEST_PASSWORD,
        session: null,
        ip: IP,
      }),
    ).toEqual({ next: "sign-in", email });
    expect(await db().select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it("account step: creates a new account with a hashed password; a customer only from a fresh session of their own (+ notice email); never over an existing password", async () => {
    const shop = await makeShop({ name: "Corner Café" });
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("brand-new");
    const { inviteId, token } = await invite(owner, email);
    expect(
      await codeOf(() =>
        startInviteAccount({ token, name: "Nia", password: "short", session: null, ip: IP }),
      ),
    ).toBe("VALIDATION");
    expect(
      await codeOf(() =>
        startInviteAccount({
          token,
          name: "Nia",
          password: "password123456",
          session: null,
          ip: IP,
        }),
      ),
    ).toBe("VALIDATION");
    expect(
      await startInviteAccount({
        token,
        name: "Nia",
        password: TEST_PASSWORD,
        session: null,
        ip: IP,
      }),
    ).toEqual({ next: "sign-in", email });
    const [created] = await db().select().from(users).where(eq(users.email, email));
    expect(created).toMatchObject({ name: "Nia", emailVerified: true, twoFactorEnabled: false });
    const [cred] = await db()
      .select()
      .from(accounts)
      .where(and(eq(accounts.userId, created?.id ?? ""), eq(accounts.providerId, "credential")));
    expect(cred?.password).toMatch(/^\$argon2id\$/);
    expect((await inviteRow(inviteId)).credentialUserId).toBe(created?.id);

    const customer = await makeUser({ password: null });
    const c = await invite(owner, customer.email);
    const stale = fakeSession(customer, { createdAt: new Date(Date.now() - 16 * 60_000) });
    expect(
      await codeOf(() =>
        startInviteAccount({
          token: c.token,
          name: "Cy",
          password: TEST_PASSWORD,
          session: stale,
          ip: IP,
        }),
      ),
    ).toBe("REAUTH_REQUIRED");
    expect(
      await codeOf(() =>
        startInviteAccount({
          token: c.token,
          name: "Cy",
          password: TEST_PASSWORD,
          session: null,
          ip: IP,
        }),
      ),
    ).toBe("REAUTH_REQUIRED");
    await addSession(customer.id, false);
    await startInviteAccount({
      token: c.token,
      name: "Cy",
      password: TEST_PASSWORD,
      session: fakeSession(customer),
      ip: IP,
    });
    expect(await sessionCount(customer.id)).toBe(0); // C-25
    // Security review MEDIUM 2: both password grants are audited (user, invite, new or existing), no address.
    const grants = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "staff.invite_password_set"),
          sql`${auditLogs.entityId} IN (${created?.id ?? ""}, ${customer.id})`,
        ),
      );
    expect(
      grants
        .map((g) => ({ entityId: g.entityId, meta: g.meta, hasIp: g.ipHash !== null }))
        .sort((a, b) => Number(a.meta["existingAccount"]) - Number(b.meta["existingAccount"])),
    ).toEqual([
      {
        entityId: created?.id,
        meta: { inviteId, existingAccount: false, team: "shop" },
        hasIp: true,
      },
      {
        entityId: customer.id,
        meta: { inviteId: c.inviteId, existingAccount: true, team: "shop" },
        hasIp: true,
      },
    ]);
    expect(grants.every((g) => g.entity === "user" && g.actorRole === "auth")).toBe(true);
    expect(JSON.stringify(grants)).not.toContain(customer.email);
    const notice = await latestEmailTo(customer.email, {
      subject: "A password was added to your Moz Rewards account",
    });
    expect(notice.text).toContain("Corner Café");
    // Sent when the password is set, before anyone has joined: it doesn't say they accepted.
    expect(notice.text).toContain("A password was set while you were joining Corner Café");
    expect(notice.text).not.toContain("accepted an invite");

    const staffer = await makeUser();
    const s = await invite(owner, staffer.email);
    expect(
      await codeOf(() =>
        startInviteAccount({
          token: s.token,
          name: "X",
          password: "another-long-password-1",
          session: fakeSession(staffer),
          ip: IP,
        }),
      ),
    ).toBe("FORBIDDEN");
  });
});

describe("[P2-04] the password-added notice", () => {
  it("is handed to the request's after-work, so it still goes out once the answer is sent", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const customer = await makeUser({ password: null });
    const { token } = await invite(owner, customer.email);
    later.on = true;
    onTestFinished(() => {
      later.on = false;
      later.work = [];
    });
    await startInviteAccount({
      token,
      name: "Cara",
      password: "another-long-password-1",
      session: fakeSession(customer),
      ip: IP,
    });
    expect(later.work).toHaveLength(1);
    await later.work[0]?.();
    const subject = "A password was added to your Moz Rewards account";
    expect((await latestEmailTo(customer.email, { subject })).text).toContain("A password was set");
  });
});

describe("[P2-04] C-07: a second factor is enrolled only under an open invite", () => {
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

  it("refuses enrolment without the invite, or with another address's invite; with it, the verify marks the enrolment and the accept works from that session", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const email = fakeEmail("enrol");
    const { inviteId, token } = await invite(owner, email);
    const other = await invite(owner, fakeEmail("someone-else"));
    await startInviteAccount({
      token,
      name: "Enya",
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
    expect(
      (
        await handler("/two-factor/enable", withInvite(cookies, other.token), {
          password: TEST_PASSWORD,
        })
      ).status,
    ).toBe(403);
    const enabled = await handler("/two-factor/enable", withInvite(cookies, token), {
      password: TEST_PASSWORD,
    });
    expect(enabled.status).toBe(200);
    const { totpURI } = (await enabled.json()) as { totpURI: string };
    // The verify that finishes enrolment is gated the same way.
    expect(
      (await handler("/two-factor/verify-totp", cookies, { code: totpFromUri(totpURI) })).status,
    ).toBe(403);
    const verified = await handler("/two-factor/verify-totp", withInvite(cookies, token), {
      code: totpFromUri(totpURI),
    });
    expect(verified.status).toBe(200);
    const row = await inviteRow(inviteId);
    const [user] = await db().select().from(users).where(eq(users.email, email));
    expect(row.enrolledUserId).toBe(user?.id);
    const [enrolSession] = await db()
      .select()
      .from(sessions)
      .where(eq(sessions.userId, user?.id ?? ""));
    expect(row.enrolledSessionId).toBe(enrolSession?.id);
    expect(enrolSession?.mfaVerified).toBe(false);
    const res = await acceptStaffInvite({
      token,
      session: fakeSession(
        { id: user?.id ?? "", email },
        { id: enrolSession?.id ?? "", mfaVerified: false },
      ),
      ip: IP,
    });
    expect(res.status).toBe("accepted");
  });
});

describe("[P2-04] sweep and seed check", () => {
  it("takes the password back from a customer whose invite ended unaccepted; keeps it while something needs it", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const customer = await makeUser({ password: null });
    const c = await invite(owner, customer.email);
    await startInviteAccount({
      token: c.token,
      name: "Cara",
      password: TEST_PASSWORD,
      session: fakeSession(customer),
      ip: IP,
    });
    await withTotp(customer.id);
    expect(await privilegedKind(customer.id)).toBe("staff");
    expect(await privilegedWithoutTotp(db())).not.toContain(customer.email);
    await revokeInvite(owner, { inviteId: c.inviteId, ip: IP });
    const res = await sweepStaffInvites(SWEEP);
    expect(res.removed).toBeGreaterThanOrEqual(1);
    expect(await privilegedKind(customer.id)).toBeNull();
    const [u] = await db().select().from(users).where(eq(users.id, customer.id));
    expect(u?.twoFactorEnabled).toBe(false);
    expect((await inviteRow(c.inviteId)).sweptAt).not.toBeNull();
    // Security review MEDIUM 2: each removal is audited per user (system actor, the invite, no address).
    const removals = await db()
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "staff.invite_credential_removed"),
          eq(auditLogs.entityId, customer.id),
        ),
      );
    expect(removals.map((r) => ({ entity: r.entity, role: r.actorRole, meta: r.meta }))).toEqual([
      { entity: "user", role: "system", meta: { inviteId: c.inviteId } },
    ]);

    // A second invite that is accepted keeps the password.
    const s2 = await makeShop();
    const o2 = await ownerOf(s2.id);
    const kept = await makeUser({ password: null });
    const k = await invite(o2, kept.email);
    await startInviteAccount({
      token: k.token,
      name: "Kay",
      password: TEST_PASSWORD,
      session: fakeSession(kept),
      ip: IP,
    });
    await withTotp(kept.id);
    const other = await invite(owner, kept.email);
    await revokeInvite(owner, { inviteId: other.inviteId, ip: IP });
    await acceptStaffInvite({ token: k.token, session: fakeSession(kept), ip: IP });
    await sweepStaffInvites(SWEEP);
    expect(await privilegedKind(kept.id)).toBe("staff");
    const keptRows = await db()
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "staff.invite_credential_removed"),
          eq(auditLogs.entityId, kept.id),
        ),
      );
    expect(keptRows).toHaveLength(0);
  });

  it("[W6] an invite's address goes 30 days after it was accepted, revoked or expired; the row stays", async () => {
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    const placeholder = (id: string) => `erased+${id}@erased.invalid`;
    const inserted = async (over: Partial<typeof staffInvites.$inferInsert> = {}) => {
      const id = newId();
      const email = fakeEmail();
      await db()
        .insert(staffInvites)
        .values({
          id,
          shopId: shop.id,
          email,
          role: "staff",
          perAwardLimit: 100,
          tokenHash: randomBytes(32).toString("base64url"),
          expiresAt: daysAgo(60),
          ...over,
        });
      return { id, email };
    };
    const member = await makeUser();

    const accepted = await inserted({ acceptedAt: daysAgo(31), acceptedBy: member.id });
    const revoked = await inserted({ revokedAt: daysAgo(31) });
    const expired = await inserted({ expiresAt: daysAgo(31) });
    const sweptCredential = await inserted({ credentialUserId: member.id, sweptAt: daysAgo(40) });
    const ownerInvite = await inserted({ role: "owner", perAwardLimit: null });
    const gone = [accepted, revoked, expired, sweptCredential, ownerInvite];

    // Under 30 days since it ended (an old expiry doesn't count once it was accepted or revoked), or still open.
    const acceptedLately = await inserted({ acceptedAt: daysAgo(29), acceptedBy: member.id });
    const revokedLately = await inserted({ revokedAt: daysAgo(29) });
    const expiredLately = await inserted({ expiresAt: daysAgo(29) });
    const open = await inserted({ expiresAt: daysAgo(-7) });
    const kept = [acceptedLately, revokedLately, expiredLately, open];

    // A shop with no active owner: an admin still re-sends its owner invite; once revoked, that one goes too.
    const ownerless = await makeShop();
    const waiting = await inserted({ shopId: ownerless.id, role: "owner", perAwardLimit: null });
    const waitingRevoked = await inserted({
      shopId: ownerless.id,
      role: "owner",
      perAwardLimit: null,
      revokedAt: daysAgo(31),
    });
    kept.push(waiting);
    gone.push(waitingRevoked);

    // Nobody can join a closed shop: its owner invite goes too, 30 days after the shop closed.
    for (const [closedDays, list] of [
      [31, gone],
      [29, kept],
    ] as const) {
      const closed = await makeShop();
      await db().update(shops).set({ status: "closed" }).where(eq(shops.id, closed.id));
      // A second write: the trigger of 0034 stamps the closing itself with now().
      await db()
        .update(shops)
        .set({ closedAt: daysAgo(closedDays) })
        .where(eq(shops.id, closed.id));
      list.push(await inserted({ shopId: closed.id, role: "owner", perAwardLimit: null }));
    }

    const before = new Map<string, Awaited<ReturnType<typeof inviteRow>>>();
    for (const i of [...gone, ...kept]) before.set(i.id, await inviteRow(i.id));

    // The credential sweep hasn't looked at this one: the clearing leaves it alone.
    const unswept = await inserted({ credentialUserId: member.id });
    // Two at a time, as the job loops: never more than the limit, and it comes to an end.
    const batches: number[] = [];
    do batches.push(await clearClosedInviteAddresses(SWEEP, 2));
    while (batches.at(-1) === 2);
    expect(Math.max(...batches)).toBe(2);
    expect((await inviteRow(unswept.id)).email).toBe(unswept.email);

    for (const i of gone) {
      const row = await inviteRow(i.id);
      const was = before.get(i.id);
      if (!was) throw new Error("no row from before");
      expect(row.email).toBe(placeholder(i.id));
      // An expired one is closed as well, by nobody; nothing else about the invite changes.
      const closedNow = !was.acceptedAt && !was.revokedAt;
      if (closedNow) expect(row.revokedAt).not.toBeNull();
      expect({ ...row, email: "", updatedAt: null, revokedAt: null }).toEqual({
        ...was,
        email: "",
        updatedAt: null,
        revokedAt: null,
      });
      if (!closedNow) expect(row.revokedAt).toEqual(was.revokedAt);
    }
    for (const i of kept) expect(await inviteRow(i.id)).toEqual(before.get(i.id));

    // The whole job: it sweeps the leftover credential first, then clears that invite in the same run.
    const run = await sweepStaffInvites(SWEEP);
    expect(run.cleared).toBeGreaterThanOrEqual(1);
    expect((await inviteRow(unswept.id)).email).toBe(placeholder(unswept.id));

    // A second run finds nothing, and the freed address can be invited again.
    const settled = await inviteRow(expired.id);
    expect((await sweepStaffInvites(SWEEP)).cleared).toBe(0);
    expect(await inviteRow(expired.id)).toEqual(settled);
    const again = await invite(owner, expired.email);
    expect((await inviteRow(again.inviteId)).email).toBe(expired.email);
  });

  it("the staging seed check flags a password account without TOTP unless its address has an open invite", async () => {
    const lonely = await makeUser();
    expect(await privilegedWithoutTotp(db())).toContain(lonely.email);
    const shop = await makeShop();
    const owner = await ownerOf(shop.id);
    await invite(owner, lonely.email);
    expect(await privilegedWithoutTotp(db())).not.toContain(lonely.email);
  });

  it("[W6] an open invite doesn't hide an active team or admin account without TOTP: reported, never a stopped deploy", async () => {
    const check = () => privilegedTotpCheck(db());
    const owner = await ownerOf((await makeShop()).id);
    // Between setting a password and enrolling: not on a team yet, so nothing to say.
    const joining = await makeUser();
    await invite(owner, joining.email);
    expect((await check()).onTeamUnderInviteIds).not.toContain(joining.id);

    // Already on another shop's team (or an admin): flagged while no invite is open, reported while one is.
    const member = await makeUser();
    await makeStaff((await makeShop()).id, member.id, "staff");
    const admin = await makeUser();
    await makeAdmin(admin.id, "support");
    for (const u of [member, admin]) {
      const before = await check();
      expect(before.unprotectedIds).toContain(u.id);
      expect(before.onTeamUnderInviteIds).not.toContain(u.id);
      await invite(owner, u.email);
      const after = await check();
      expect(after.unprotectedIds).not.toContain(u.id);
      expect(after.onTeamUnderInviteIds).toContain(u.id);
      // With two-step on there is nothing to report.
      await withTotp(u.id);
      expect((await check()).onTeamUnderInviteIds).not.toContain(u.id);
    }
  });
});
