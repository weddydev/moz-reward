import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import {
  type AdminScope,
  authScope,
  mintAdminScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  dataRequests,
  passkeys,
  sessions,
  shopStaff,
  shops,
  staffInvites,
  twoFactors,
  users,
  verifications,
} from "@/server/db/schema";
import { poolFor, transaction, withScope } from "@/server/repos/_base";
import { readOpenOwnerInvite, reissueOwnerInvite } from "@/server/repos/owner-invites";
import { inviteTokenHash } from "@/server/security/invite-token";
import { fakeEmail, makeAdmin, makeShop, makeStaff, makeUser } from "../fixtures/factories";

/**
 * P5-14 fu-A-mfareset step A (docs/plans/fu-A-mfareset.md; security design check 23 Dec 2026): migration 0153's walls.
 * The reset definer and every refusal, who may write a `reenrol` row and how (guard, policies), the other write paths
 * on `staff_invites`, and the invitee's definers re-checking the target each time. Until step C grants it, nobody may
 * run the reset: the first test proves that, the rest grant it to moz_app for this file only.
 */
const RESET = "public.admin_reset_staff_second_factor(uuid, uuid, uuid, text)";
const AUTH = authScope("P5-14 tests: the invitee's definers");
const WORKER = systemScope("P5-14 tests: worker writes");
const DENIED = "42501";

const token = () => randomBytes(32).toString("base64url");
const hash = () => inviteTokenHash(token());

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "THROWN";
  }
  return undefined;
}

async function withTotp(userId: string): Promise<void> {
  await db()
    .insert(twoFactors)
    .values({ userId, secret: "unused-in-these-tests", backupCodes: "unused", verified: true });
  await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, userId));
}

async function adminOwner(): Promise<AdminScope> {
  const u = await makeUser({ name: "Ada Admin" });
  await makeAdmin(u.id, "owner");
  return mintAdminScope({ userId: u.id, role: "owner" });
}

async function addSession(userId: string): Promise<string> {
  const id = newId();
  await db()
    .insert(sessions)
    .values({ id, userId, token: newId(), expiresAt: new Date(Date.now() + 3_600_000) });
  return id;
}

/** A shop with an owner and a protected staff member. */
async function team(over: Partial<typeof shops.$inferInsert> = {}) {
  const shop = await makeShop(over);
  const owner = await makeUser({ name: "Olivia Owner" });
  await makeStaff(shop.id, owner.id, "owner");
  const member = await makeUser({ name: "Sam Staff" });
  const row = await makeStaff(shop.id, member.id, "staff", { perAwardLimit: 150 });
  await withTotp(member.id);
  return { shop, owner, member, row };
}

/** Closes a shop as of `days` ago (closing stamps `closed_at` itself, so the date is moved back after). */
async function closeShopAgo(shopId: ShopId, days: number): Promise<void> {
  await db().update(shops).set({ status: "closed" }).where(eq(shops.id, shopId));
  await db()
    .update(shops)
    .set({ closedAt: sql`now() - make_interval(days => ${days})` })
    .where(eq(shops.id, shopId));
}

type ResetResult = { status: string; revoked_invites: number; other_shops: number };
async function reset(
  scope: AdminScope,
  shopId: string,
  userId: string,
  over: { inviteId?: string; tokenHash?: string } = {},
): Promise<ResetResult & { inviteId: string }> {
  const inviteId = over.inviteId ?? newId();
  const rows = await withScope(scope, (q) =>
    q.execute<ResetResult>(
      sql`SELECT * FROM admin_reset_staff_second_factor(${shopId}::uuid, ${userId}::uuid, ${inviteId}::uuid, ${over.tokenHash ?? hash()})`,
    ),
  );
  const r = [...rows][0];
  if (!r) throw new Error("reset: no row");
  return { ...r, inviteId };
}

async function invite(id: string) {
  const [row] = await db().select().from(staffInvites).where(eq(staffInvites.id, id));
  if (!row) throw new Error("no invite row");
  return row;
}

/** Changes rows past the guard (replica mode: no triggers), for states only time can bring. */
const pastTheGuard = (change: SQL) =>
  db().transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(change);
  });

const openReenrols = (userId: string) =>
  db()
    .select({ id: staffInvites.id })
    .from(staffInvites)
    .where(
      and(
        eq(staffInvites.targetUserId, userId),
        isNull(staffInvites.acceptedAt),
        isNull(staffInvites.revokedAt),
      ),
    );

/** An open `join` invite, written past the guard's web rules by the owner connection. */
async function joinInvite(
  shopId: string,
  email: string,
  over: Partial<typeof staffInvites.$inferInsert> = {},
) {
  const id = newId();
  const tokenHash = hash();
  await db()
    .insert(staffInvites)
    .values({
      id,
      shopId,
      email: email.toLowerCase(),
      role: "staff",
      perAwardLimit: 100,
      tokenHash,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      ...over,
    });
  return { id, tokenHash };
}

const auth = <T extends Record<string, unknown>>(q: SQL) =>
  poolFor(AUTH)
    .execute<T>(q)
    .then((rows) => [...rows][0]);
const preview = (h: string) =>
  auth<{ status: string; kind: string; target_user_id: string | null }>(
    sql`SELECT * FROM staff_invite_preview(${h})`,
  );
const markEnrolled = async (h: string, userId: string, sessionId: string) =>
  (
    await auth<{ ok: boolean }>(
      sql`SELECT staff_invite_mark_enrolled(${h}, ${userId}::uuid, ${sessionId}::uuid) AS ok`,
    )
  )?.ok;
const accept = async (h: string, userId: string, sessionId: string, mfa = false) =>
  (
    await auth<{ status: string }>(
      sql`SELECT * FROM staff_invite_accept(${h}, ${userId}::uuid, ${sessionId}::uuid, ${mfa}, ${newId()}::uuid)`,
    )
  )?.status;

describe("[P5-14] two-step reset, step A: nothing can start one yet", () => {
  it("nobody may EXECUTE the reset definer until step C, and no other role can write a `reenrol` row", async () => {
    const [fn] = await db().execute(sql`
      SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef, p.proconfig AS config,
             has_function_privilege('moz_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('moz_auth', p.oid, 'EXECUTE') AS auth,
             has_function_privilege('moz_worker', p.oid, 'EXECUTE') AS worker,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE a.grantee <> p.proowner) AS anyone
        FROM pg_proc p WHERE p.oid = ${RESET}::regprocedure`);
    expect(fn).toEqual({
      owner: "moz_admin_2fa_reset",
      secdef: true,
      config: ["search_path=pg_catalog, public, pg_temp"],
      app: false,
      auth: false,
      worker: false,
      anyone: false,
    });
    const { shop, owner, member } = await team();
    const admin = await adminOwner();
    expect(await codeOf(() => reset(admin, shop.id, member.id))).toBe(DENIED);
    const insert = sql`INSERT INTO staff_invites
        (id, shop_id, email, role, per_award_limit, kind, target_user_id, token_hash, expires_at, invited_by)
      VALUES (${newId()}::uuid, ${shop.id}::uuid, ${member.email.toLowerCase()}, 'staff', 100, 'reenrol',
              ${member.id}::uuid, ${hash()}, now() + interval '7 days', ${owner.id}::uuid)`;
    const shopScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    expect(await codeOf(() => withScope(shopScope, (q) => q.execute(insert)))).toBe(DENIED);
    expect(await codeOf(() => withScope(admin, (q) => q.execute(insert)))).toBe(DENIED);
    expect(await codeOf(() => withScope(WORKER, (q) => q.execute(insert)))).toBe(DENIED);
    // Not even the migrator's connection: only the definer's owner role passes the guard.
    expect(await codeOf(() => db().execute(insert))).toBe(DENIED);
    expect(await openReenrols(member.id)).toHaveLength(0);
  });

  it("the re-created preview keeps its owner and its one grantee, the invitee definers theirs", async () => {
    const rows = await db().execute(sql`
      SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef,
             has_function_privilege('moz_auth', p.oid, 'EXECUTE') AS auth,
             has_function_privilege('moz_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('moz_worker', p.oid, 'EXECUTE') AS worker
        FROM pg_proc p WHERE p.proname LIKE 'staff_invite_%' AND p.prosecdef ORDER BY 1`);
    expect([...rows]).toEqual(
      [
        "staff_invite_accept",
        "staff_invite_mark_credential",
        "staff_invite_mark_enrolled",
        "staff_invite_preview",
      ].map((name) => ({
        name,
        owner: "moz_invite",
        secdef: true,
        auth: true,
        app: false,
        worker: false,
      })),
    );
  });
});

describe("[P5-14] two-step reset, step A: the definers and guards", () => {
  beforeAll(async () => {
    await db().execute(sql.raw(`GRANT EXECUTE ON FUNCTION ${RESET} TO moz_app`));
  });
  // Rule 7's caps count 24 h of resets in the whole database: each test starts with none.
  beforeEach(() =>
    pastTheGuard(sql`UPDATE staff_invites SET created_at = created_at - interval '2 days',
      expires_at = expires_at - interval '2 days' WHERE kind = 'reenrol'`),
  );
  afterAll(async () => {
    await db().execute(sql.raw(`REVOKE EXECUTE ON FUNCTION ${RESET} FROM moz_app`));
  });

  it("a reset clears every factor, trusted device and session, adds one 24 h link and changes nothing else", async () => {
    const admin = await adminOwner();
    const { shop, member, row } = await team();
    const other = await makeShop();
    await makeStaff(other.id, member.id, "staff");
    await db().insert(passkeys).values({
      publicKey: "pk",
      userId: member.id,
      credentialID: newId(),
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
    });
    const trust = `trust-device-${newId()}`;
    const signIn = `sign-in-${newId()}`;
    const later = new Date(Date.now() + 86_400_000);
    await db()
      .insert(verifications)
      .values([
        { identifier: trust, value: member.id, expiresAt: later },
        { identifier: signIn, value: member.id, expiresAt: later },
      ]);
    await addSession(member.id);
    const [userBefore] = await db().select().from(users).where(eq(users.id, member.id));
    const r = await reset(admin, shop.id, member.id);
    expect(r).toMatchObject({ status: "reset", revoked_invites: 0, other_shops: 1 });
    for (const t of [twoFactors, passkeys, sessions] as const) {
      expect(await db().select().from(t).where(eq(t.userId, member.id))).toHaveLength(0);
    }
    const left = await db()
      .select({ identifier: verifications.identifier })
      .from(verifications)
      .where(inArray(verifications.identifier, [trust, signIn]));
    expect(left).toEqual([{ identifier: signIn }]);
    const [userAfter] = await db().select().from(users).where(eq(users.id, member.id));
    expect({ ...userAfter, updatedAt: null }).toEqual({
      ...userBefore,
      twoFactorEnabled: false,
      updatedAt: null,
    });
    const [rowAfter] = await db().select().from(shopStaff).where(eq(shopStaff.id, row.id));
    expect(rowAfter).toEqual(row);
    const link = await invite(r.inviteId);
    expect(link).toMatchObject({
      kind: "reenrol",
      targetUserId: member.id,
      shopId: shop.id,
      email: member.email.toLowerCase(),
      role: "staff",
      perAwardLimit: 150,
      invitedBy: admin.userId,
      sendCount: 1,
    });
    expect(link.expiresAt.getTime() - link.createdAt.getTime()).toBe(24 * 3_600_000);
    // A member with no factor left may be reset again: that is how a new link is made.
    expect((await reset(admin, shop.id, member.id)).status).toBe("reset");
  });

  it("a reset revokes every open row for that shop and address (expired too) and the person's links at all shops", async () => {
    const admin = await adminOwner();
    const { shop, member } = await team();
    const other = await makeShop();
    await makeStaff(other.id, member.id, "staff");
    const elsewhere = await reset(admin, other.id, member.id);
    const expired = await joinInvite(shop.id, member.email, {
      expiresAt: new Date(Date.now() - 60_000),
    });
    const joinElsewhere = await joinInvite((await makeShop()).id, member.email);
    const r = await reset(admin, shop.id, member.id);
    expect(r).toMatchObject({ status: "reset", revoked_invites: 2 });
    expect((await invite(elsewhere.inviteId)).revokedBy).toBe(admin.userId);
    expect((await invite(expired.id)).revokedAt).not.toBeNull();
    expect((await invite(joinElsewhere.id)).revokedAt).toBeNull();
    expect(await openReenrols(member.id)).toEqual([{ id: r.inviteId }]);
  });

  it("refuses, changing nothing: yourself, an admin, not on this team, removed, an owner elsewhere, a closed account or shop", async () => {
    const admin = await adminOwner();
    const mine = await team();
    const refused = async (shopId: string, userId: string, status: string) => {
      const before = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
      const session = await addSession(userId);
      expect(await reset(admin, shopId, userId)).toMatchObject({ status, revoked_invites: 0 });
      expect(await db().select().from(twoFactors).where(eq(twoFactors.userId, userId))).toEqual(
        before,
      );
      expect(await db().select().from(sessions).where(eq(sessions.id, session))).toHaveLength(1);
      expect(await openReenrols(userId)).toHaveLength(0);
    };
    await refused(mine.shop.id, admin.userId, "self");

    // Any admin row, active or not.
    const exAdmin = await team();
    await makeAdmin(exAdmin.member.id, "support", { active: false });
    await refused(exAdmin.shop.id, exAdmin.member.id, "admin");

    // Shop B's person under shop A's id; a customer; a removed member.
    const theirs = await team();
    await refused(mine.shop.id, theirs.member.id, "not_member");
    await refused(mine.shop.id, (await makeUser()).id, "not_member");
    const gone = await team();
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, gone.row.id));
    await refused(gone.shop.id, gone.member.id, "not_member");

    // Staff here, owner of another shop: only from the shop they own.
    const both = await team();
    const owned = await makeShop();
    await makeStaff(owned.id, both.member.id, "owner");
    await refused(both.shop.id, both.member.id, "owner_elsewhere");
    expect((await reset(admin, owned.id, both.member.id)).status).toBe("reset");

    const blocked = await team();
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.member.id));
    await refused(blocked.shop.id, blocked.member.id, "unavailable");
    const leaving = await team();
    await db()
      .insert(dataRequests)
      .values({
        userId: leaving.member.id,
        kind: "deletion",
        source: "admin",
        requestedBy: admin.userId,
        status: "pending",
        dueAt: new Date(Date.now() + 86_400_000),
      });
    await refused(leaving.shop.id, leaving.member.id, "unavailable");

    const longClosed = await team();
    await closeShopAgo(longClosed.shop.id, 31);
    await refused(longClosed.shop.id, longClosed.member.id, "shop_closed");
    const justClosed = await team();
    await closeShopAgo(justClosed.shop.id, 29);
    expect((await reset(admin, justClosed.shop.id, justClosed.member.id)).status).toBe("reset");
    const suspended = await team({ status: "suspended" });
    expect((await reset(admin, suspended.shop.id, suspended.member.id)).status).toBe("reset");
  });

  it("only an active admin owner may call it: other admin roles, shop owners, the worker and a bad token hash are refused", async () => {
    const { shop, owner, member } = await team();
    for (const role of ["support", "moderator", "finance"] as const) {
      const u = await makeUser();
      await makeAdmin(u.id, role);
      expect(
        await codeOf(() => reset(mintAdminScope({ userId: u.id, role }), shop.id, member.id)),
      ).toBe(DENIED);
      // A scope that claims more than the database knows gets nothing either.
      expect(
        await codeOf(() =>
          reset(mintAdminScope({ userId: u.id, role: "owner" }), shop.id, member.id),
        ),
      ).toBe(DENIED);
    }
    const call = sql`SELECT * FROM admin_reset_staff_second_factor(${shop.id}::uuid, ${member.id}::uuid, ${newId()}::uuid, ${hash()})`;
    const shopScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    expect(await codeOf(() => withScope(shopScope, (q) => q.execute(call)))).toBe(DENIED);
    expect(await codeOf(() => withScope(WORKER, (q) => q.execute(call)))).toBe(DENIED);
    expect(await codeOf(() => poolFor(AUTH).execute(call))).toBe(DENIED);
    expect(
      await codeOf(async () => reset(await adminOwner(), shop.id, member.id, { tokenHash: "x" })),
    ).toBe("22023");
    expect(await openReenrols(member.id)).toHaveLength(0);
  });

  it("two resets at once leave one open link; a removal racing a reset never leaves a usable one", async () => {
    const [a, b] = [await adminOwner(), await adminOwner()];
    const { shop, member, row } = await team();
    const done = await Promise.all([reset(a, shop.id, member.id), reset(b, shop.id, member.id)]);
    expect(done.map((d) => d.status)).toEqual(["reset", "reset"]);
    expect(await openReenrols(member.id)).toHaveLength(1);

    // The removal holds the team row; the reset waits for it, then sees the member gone.
    let waiting: Promise<ResetResult> | undefined;
    await db().transaction(async (tx) => {
      await tx.update(shopStaff).set({ active: false }).where(eq(shopStaff.id, row.id));
      waiting = reset(a, shop.id, member.id);
      await expect
        .poll(async () => {
          const [w] = await db().execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query LIKE '%admin_reset_staff_second_factor%'`);
          return w?.n;
        })
        .toBeGreaterThan(0);
    });
    expect((await waiting)?.status).toBe("not_member");
  });

  it("the mail job's rotation: the admin owner who made the link, exactly 24 h, never once used to enrol, expired or closed", async () => {
    const admin = await adminOwner();
    const { shop, owner, member } = await team();
    const { inviteId } = await reset(admin, shop.id, member.id);
    const rotate = (life = "24 hours", extra: SQL = sql``) => sql`
      UPDATE staff_invites SET token_hash = ${hash()}, expires_at = now() + ${life}::interval,
             send_count = send_count + 1 ${extra} WHERE id = ${inviteId}::uuid RETURNING id`;
    const as = async (scope: Parameters<typeof withScope>[0], q: SQL) => {
      try {
        return [...(await withScope(scope, (d) => d.execute(q)))].length;
      } catch (err) {
        const e = err as { code?: string; cause?: { code?: string } };
        return e.cause?.code ?? e.code;
      }
    };
    expect(await as(admin, rotate())).toBe(1);
    expect((await invite(inviteId)).sendCount).toBe(2);
    expect(await as(admin, rotate("7 days"))).toBe(DENIED);
    expect(await as(admin, rotate("24 hours", sql`, role = 'owner', per_award_limit = NULL`))).toBe(
      DENIED,
    );
    // Another admin owner, and every other admin role, reach no row.
    expect(await as(await adminOwner(), rotate())).toBe(0);
    const support = await makeUser();
    await makeAdmin(support.id, "support");
    expect(await as(mintAdminScope({ userId: support.id, role: "support" }), rotate())).toBe(0);
    // The shop's owner sees the row and may revoke it, never re-send it (24 h or 7 days).
    const shopScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    expect(await as(shopScope, rotate())).toBe(DENIED);
    expect(await as(shopScope, rotate("7 days"))).toBe(DENIED);
    // An expired link is not brought back: a new reset makes a new one.
    await pastTheGuard(
      sql`UPDATE staff_invites SET expires_at = now() - interval '1 second' WHERE id = ${inviteId}::uuid`,
    );
    expect(await as(admin, rotate())).not.toBe(1);
    // Nor is one kept alive: 24 h after the reset it is rotated no more, though the last mail's 24 h still run.
    const kept = await reset(admin, shop.id, member.id);
    const rotateKept =
      () => sql`UPDATE staff_invites SET token_hash = ${hash()}, expires_at = now() + interval '24 hours',
      send_count = send_count + 1 WHERE id = ${kept.inviteId}::uuid RETURNING id`;
    await pastTheGuard(
      sql`UPDATE staff_invites SET created_at = now() - interval '23 hours 59 minutes' WHERE id = ${kept.inviteId}::uuid`,
    );
    expect(await as(admin, rotateKept())).toBe(1);
    await pastTheGuard(
      sql`UPDATE staff_invites SET created_at = now() - interval '24 hours 1 minute' WHERE id = ${kept.inviteId}::uuid`,
    );
    expect(await as(admin, rotateKept())).toBe(DENIED);

    const second = await reset(admin, shop.id, member.id);
    await db()
      .update(staffInvites)
      .set({ enrolledUserId: member.id, enrolledSessionId: newId(), enrolledAt: new Date() })
      .where(eq(staffInvites.id, second.inviteId));
    const used = sql`UPDATE staff_invites SET token_hash = ${hash()}, expires_at = now() + interval '24 hours',
        send_count = send_count + 1, enrolled_user_id = NULL, enrolled_session_id = NULL, enrolled_at = NULL
      WHERE id = ${second.inviteId}::uuid RETURNING id`;
    expect(await as(admin, used)).not.toBe(1);
    const revoke = sql`UPDATE staff_invites SET revoked_at = now(), revoked_by = ${owner.id}::uuid
      WHERE id = ${second.inviteId}::uuid RETURNING id`;
    expect(await as(shopScope, revoke)).toBe(1);
    expect(await as(admin, used)).toBe(0);
  });

  it("kind and target never change, for any role, and the CHECK ties them", async () => {
    const admin = await adminOwner();
    const { shop, owner, member } = await team();
    const { inviteId } = await reset(admin, shop.id, member.id);
    const join = await joinInvite(shop.id, fakeEmail("join"));
    const shopScope = mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" });
    const changes = [
      sql`UPDATE staff_invites SET kind = 'join', target_user_id = NULL WHERE id = ${inviteId}::uuid`,
      sql`UPDATE staff_invites SET target_user_id = ${owner.id}::uuid WHERE id = ${inviteId}::uuid`,
      sql`UPDATE staff_invites SET kind = 'reenrol', target_user_id = ${member.id}::uuid WHERE id = ${join.id}::uuid`,
    ];
    for (const change of changes) {
      expect(await codeOf(() => withScope(shopScope, (q) => q.execute(change)))).toBe(DENIED);
      expect(await codeOf(() => withScope(WORKER, (q) => q.execute(change)))).toBe(DENIED);
      expect(await codeOf(() => db().execute(change))).toBe(DENIED);
    }
    expect(
      await codeOf(() => joinInvite(shop.id, fakeEmail("odd"), { targetUserId: member.id })),
    ).toBe("23514");
  });

  it("no role rewrites a `reenrol`: the worker and the table's owner can't change its token, dates, address or sender, or re-open it", async () => {
    const admin = await adminOwner();
    const { shop, owner, member } = await team();
    const { inviteId } = await reset(admin, shop.id, member.id);
    const other = await makeShop();
    const refused = async (set: SQL) => {
      const change = sql`UPDATE staff_invites SET ${set} WHERE id = ${inviteId}::uuid`;
      expect(await codeOf(() => withScope(WORKER, (q) => q.execute(change)))).toBe(DENIED);
      expect(await codeOf(() => db().execute(change))).toBe(DENIED);
    };
    const before = await invite(inviteId);
    await refused(sql`token_hash = ${hash()}, expires_at = now() + interval '24 hours'`);
    await refused(sql`token_hash = ${hash()}`);
    await refused(sql`expires_at = now() + interval '30 days'`);
    await refused(sql`email = ${fakeEmail("thief").toLowerCase()}`);
    await refused(sql`invited_by = ${owner.id}::uuid`);
    await refused(sql`shop_id = ${other.id}::uuid`);
    await refused(sql`created_at = now() + interval '1 day'`);
    expect(await invite(inviteId)).toEqual(before);
    // The foreign key's own write: the sender's account is deleted, the row stays.
    await db().delete(users).where(eq(users.id, admin.userId));
    expect((await invite(inviteId)).invitedBy).toBeNull();
    await db().execute(
      sql`UPDATE staff_invites SET revoked_at = now() WHERE id = ${inviteId}::uuid`,
    );
    await refused(sql`revoked_at = NULL`);
    const done = await reset(await adminOwner(), shop.id, member.id);
    await pastTheGuard(
      sql`UPDATE staff_invites SET accepted_at = now() WHERE id = ${done.inviteId}::uuid`,
    );
    const reopen = sql`UPDATE staff_invites SET accepted_at = NULL WHERE id = ${done.inviteId}::uuid`;
    expect(await codeOf(() => withScope(WORKER, (q) => q.execute(reopen)))).toBe(DENIED);
  });

  it("the definer counts too: the 4th reset of a person, an admin's 11th and the platform's 21st in 24 h change nothing", async () => {
    const t = await team();
    const limited = async (admin: AdminScope, who: Awaited<ReturnType<typeof team>>) => {
      await db().delete(twoFactors).where(eq(twoFactors.userId, who.member.id));
      await withTotp(who.member.id);
      const session = await addSession(who.member.id);
      const open = await openReenrols(who.member.id);
      expect(await reset(admin, who.shop.id, who.member.id)).toMatchObject({ status: "limited" });
      expect(await db().select().from(sessions).where(eq(sessions.id, session))).toHaveLength(1);
      expect(
        await db().select().from(twoFactors).where(eq(twoFactors.userId, who.member.id)),
      ).toHaveLength(1);
      expect(await openReenrols(who.member.id)).toEqual(open);
    };
    // One person: 3, whoever asks.
    for (let n = 0; n < 3; n += 1) {
      expect((await reset(await adminOwner(), t.shop.id, t.member.id)).status).toBe("reset");
    }
    await limited(await adminOwner(), t);
    // One admin owner: 10.
    const busy = await adminOwner();
    for (let n = 0; n < 10; n += 1) {
      const x = await team();
      expect((await reset(busy, x.shop.id, x.member.id)).status).toBe("reset");
    }
    await limited(busy, await team());
    // Everybody together: 20, counted under one lock (two at once can't both be the 20th).
    for (let n = 0; n < 6; n += 1) {
      const x = await team();
      expect((await reset(await adminOwner(), x.shop.id, x.member.id)).status).toBe("reset");
    }
    const [x, y] = [await team(), await team()];
    const last = await Promise.all([
      reset(await adminOwner(), x.shop.id, x.member.id),
      reset(await adminOwner(), y.shop.id, y.member.id),
    ]);
    expect(last.map((r) => r.status).sort()).toEqual(["limited", "reset"]);
    await limited(await adminOwner(), await team());
    // A day later they no longer count.
    await pastTheGuard(sql`UPDATE staff_invites SET created_at = created_at - interval '24 hours 1 minute'
      WHERE kind = 'reenrol'`);
    expect((await reset(busy, t.shop.id, t.member.id)).status).toBe("reset");
  });

  it("an erasure closes and anonymises the person's `reenrol` rows, also one sent to an address they no longer have", async () => {
    const admin = await adminOwner();
    const { shop, member } = await team();
    const { inviteId } = await reset(admin, shop.id, member.id);
    const old = member.email.toLowerCase();
    await db()
      .update(users)
      .set({ email: fakeEmail("renamed") })
      .where(eq(users.id, member.id));
    const [request] = await db()
      .insert(dataRequests)
      .values({
        userId: member.id,
        kind: "deletion",
        source: "admin",
        requestedBy: admin.userId,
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
    const row = await invite(inviteId);
    expect(row.revokedAt).not.toBeNull();
    expect(row.email).not.toBe(old);
    expect(row.email).toBe(`erased+${inviteId}@erased.invalid`);
  });

  it("both resets lock the users row before they delete: a session being inserted is waited for, then deleted", async () => {
    const admin = await adminOwner();
    const { shop, member } = await team();
    const target = await makeUser();
    await makeAdmin(target.id, "support");
    await withTotp(target.id);
    const resets: [string, () => Promise<unknown>][] = [
      [member.id, () => reset(admin, shop.id, member.id)],
      [
        target.id,
        () =>
          withScope(admin, (q) =>
            q.execute(
              sql`SELECT * FROM admin_reset_second_factor(${target.id}::uuid, ${newId()}::uuid, ${hash()})`,
            ),
          ),
      ],
    ];
    for (const [userId, run] of resets) {
      let running: Promise<unknown> | undefined;
      await db().transaction(async (tx) => {
        // An MFA session on its way in: inserted (its foreign key holds the users row), not committed yet.
        await tx.insert(sessions).values({
          id: newId(),
          userId,
          token: newId(),
          mfaVerified: true,
          expiresAt: new Date(Date.now() + 3_600_000),
        });
        running = run();
        await expect
          .poll(async () => {
            const [w] = await db().execute<{ n: number }>(sql`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%_second_factor(%'`);
            return w?.n;
          })
          .toBeGreaterThan(0);
      });
      await running;
      expect(await db().select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
    }
  });

  it("the owner-invite paths (activation insert, admin re-issue, plan, reads) never touch a `reenrol`", async () => {
    const admin = await adminOwner();
    const { shop, owner } = await team();
    await withTotp(owner.id);
    const { inviteId } = await reset(admin, shop.id, owner.id);
    expect((await invite(inviteId)).role).toBe("owner");
    // The shop loses its last active owner behind the walls: the state in which an owner invite may be re-issued.
    await db().transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE shop_staff DISABLE TRIGGER USER`);
      await tx.update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, owner.id));
      await tx.execute(sql`ALTER TABLE shop_staff ENABLE TRIGGER USER`);
    });
    const support = await makeUser();
    await makeAdmin(support.id, "support");
    for (const scope of [admin, mintAdminScope({ userId: support.id, role: "support" })]) {
      expect(await transaction(scope, (tx) => readOpenOwnerInvite(scope, tx, shop.id))).toBeNull();
      const got = await codeOf(async () => {
        const r = await transaction(scope, (tx) => reissueOwnerInvite(scope, tx, inviteId, hash()));
        if (r !== null) throw new Error("re-issued");
      });
      expect(got).toBeUndefined();
      // The policy alone, without the query's own filter: 7 days again is refused or reaches no row.
      const direct = sql`UPDATE staff_invites SET token_hash = ${hash()}, expires_at = now() + interval '7 days',
          send_count = send_count + 1 WHERE id = ${inviteId}::uuid RETURNING id`;
      const rows = await withScope(scope, (q) => q.execute(direct)).then(
        (r) => [...r].length,
        () => 0,
      );
      expect(rows).toBe(0);
      const plan = await withScope(scope, (q) =>
        q.execute(sql`SELECT * FROM owner_invite_plan(${inviteId}::uuid)`),
      );
      expect([...plan]).toHaveLength(0);
    }
    expect((await invite(inviteId)).sendCount).toBe(1);
    const policies = await db().execute<{ name: string; def: string }>(sql`
      SELECT policyname AS name, coalesce(qual, '') || coalesce(with_check, '') AS def FROM pg_policies
       WHERE tablename = 'staff_invites'
         AND policyname IN ('staff_invites_admin_activate', 'staff_invites_admin_reissue') ORDER BY 1`);
    expect([...policies]).toHaveLength(2);
    for (const p of policies) expect(p.def).toContain("'join'::staff_invite_kind");
  });

  it("the invitee's definers: the link opens, enrols and is accepted once by its target; the team row stays, sessions end", async () => {
    const admin = await adminOwner();
    const { shop, owner, member, row } = await team();
    const h = hash();
    const { inviteId } = await reset(admin, shop.id, member.id, { tokenHash: h });
    expect(await preview(h)).toMatchObject({
      status: "open",
      kind: "reenrol",
      target_user_id: member.id,
    });
    const join = await joinInvite(shop.id, fakeEmail("new"));
    expect(await preview(join.tokenHash)).toMatchObject({
      status: "open",
      kind: "join",
      target_user_id: null,
    });
    const session = await addSession(member.id);
    // Never gives a password; not accepted before a factor exists; nobody else's session.
    expect(
      (
        await auth<{ ok: boolean }>(
          sql`SELECT staff_invite_mark_credential(${h}, ${member.id}::uuid) AS ok`,
        )
      )?.ok,
    ).toBe(false);
    expect(await accept(h, member.id, session)).toBe("no_totp");
    expect(await markEnrolled(h, member.id, session)).toBe(false);
    await withTotp(member.id);
    expect(await markEnrolled(h, owner.id, session)).toBe(false);
    expect(await accept(h, owner.id, session, true)).toBe("wrong_account");
    expect(await accept(h, member.id, session)).toBe("needs_sign_in");
    expect(await markEnrolled(h, member.id, session)).toBe(true);
    expect(await accept(h, member.id, newId())).toBe("needs_sign_in");
    await addSession(member.id);
    expect(await accept(h, member.id, session)).toBe("accepted");
    expect(await db().select().from(sessions).where(eq(sessions.userId, member.id))).toHaveLength(
      0,
    );
    const [after] = await db().select().from(shopStaff).where(eq(shopStaff.id, row.id));
    expect(after).toEqual(row);
    expect(await invite(inviteId)).toMatchObject({ acceptedBy: member.id });
    expect((await preview(h))?.status).toBe("accepted");
    expect(await accept(h, member.id, session, true)).toBe("accepted_before");
  });

  it("preview, mark-enrolled and accept each re-check the target: removed, address changed, admin, blocked, leaving, shop past its 30 days", async () => {
    const admin = await adminOwner();
    const day = 86_400_000;
    type Team = Awaited<ReturnType<typeof team>>;
    const spoil: Record<string, (t: Team) => Promise<unknown>> = {
      removed: (t) =>
        db().update(shopStaff).set({ active: false }).where(eq(shopStaff.id, t.row.id)),
      address: (t) =>
        db()
          .update(users)
          .set({ email: fakeEmail("moved") })
          .where(eq(users.id, t.member.id)),
      admin: (t) => makeAdmin(t.member.id, "support", { active: false }),
      blocked: (t) =>
        db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, t.member.id)),
      erased: (t) =>
        db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, t.member.id)),
      leaving: (t) =>
        db()
          .insert(dataRequests)
          .values({
            userId: t.member.id,
            kind: "deletion",
            source: "admin",
            requestedBy: admin.userId,
            status: "pending",
            dueAt: new Date(Date.now() + day),
          }),
      closed: (t) => closeShopAgo(t.shop.id, 31),
    };
    for (const [why, change] of Object.entries(spoil)) {
      const t = await team();
      const h = hash();
      await reset(admin, t.shop.id, t.member.id, { tokenHash: h });
      await withTotp(t.member.id);
      await change(t);
      expect((await preview(h))?.status, why).toBe("revoked");
      expect(await markEnrolled(h, t.member.id, newId()), why).toBe(false);
      expect(await accept(h, t.member.id, newId(), true), why).toBe("wrong_account");
    }
    // In the 30 redeem-only days the team still signs in, so the link still works; a join invite doesn't.
    const t = await team();
    const h = hash();
    await reset(admin, t.shop.id, t.member.id, { tokenHash: h });
    const join = await joinInvite(t.shop.id, fakeEmail("late"));
    await closeShopAgo(t.shop.id, 2);
    expect((await preview(h))?.status).toBe("open");
    expect((await preview(join.tokenHash))?.status).toBe("shop_closed");
    await withTotp(t.member.id);
    // An MFA session is not enough: the factor must have been enrolled under this link.
    expect(await accept(h, t.member.id, newId(), true)).toBe("needs_sign_in");
    expect(await markEnrolled(h, t.member.id, newId())).toBe(true);
    expect(await accept(h, t.member.id, newId(), true)).toBe("accepted");
  });

  it("rule 5: an active team member is never marked enrolled under another shop's `join` invite; a new person is", async () => {
    const { member } = await team();
    const elsewhere = await makeShop();
    const theirs = await joinInvite(elsewhere.id, member.email);
    expect(await markEnrolled(theirs.tokenHash, member.id, newId())).toBe(false);
    const fresh = await makeUser();
    await withTotp(fresh.id);
    const invited = await joinInvite(elsewhere.id, fresh.email);
    expect(await markEnrolled(invited.tokenHash, fresh.id, newId())).toBe(true);
    // Already protected, a member of one shop still joins another from an MFA session.
    expect(await accept(theirs.tokenHash, member.id, newId(), true)).toBe("accepted");
  });
});
