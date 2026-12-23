import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { variantPrefixOf } from "@/lib/uploads";
import { accountSignInBlock } from "@/server/auth/account-state";
import { decideAccountDeletion } from "@/server/authz";
import { loadPrincipal } from "@/server/authz/principal";
import {
  type AdminScope,
  authScope,
  mintAdminScope,
  mintCustomerScope,
  systemScope,
} from "@/server/authz/scope";
import { isSoleOwner } from "@/server/authz/sole-owner";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  dataRequests,
  ledgerEntries,
  outbox,
  pointRequests,
  pushSubscriptions,
  receipts,
  redemptionCodes,
  rewards,
  sessions,
  staffInvites,
  twoFactors,
  uploads,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { dsarFileKey } from "@/server/jobs/dsar-export-job";
import { sweepPendingDeletions } from "@/server/jobs/erasure-backstop";
import { runCustomerEraseJob } from "@/server/jobs/erasure-job";
import { timedSweep } from "@/server/jobs/handlers";
import { transaction, withScope } from "@/server/repos/_base";
import { hasPendingSelfDeletion } from "@/server/repos/account-deletion";
import { acceptInviteRow } from "@/server/repos/staff";
import {
  ACCOUNT_DELETION_MESSAGES,
  DELETION_FRESH_SIGN_IN_MIN,
  startOwnDeletion,
} from "@/server/services/account-deletion";
import { openCustomerDataRequest, requestOwnDataExport } from "@/server/services/data-requests";
import { requestPoints } from "@/server/services/point-requests";
import { createRedemptionCode } from "@/server/services/redemptions";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
  setShopStatus,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { ensureBucket } from "../support/storage";

const alerts = vi.hoisted(() => ({ opsAlert: vi.fn(), securityAlert: vi.fn() }));
vi.mock("@/server/security/alert", () => alerts);

/**
 * P5-01 step B (PRODUCT §17, COMPLIANCE §2; plan docs/plans/p5-01.md §2; drizzle/0139): a customer deletes their own
 * account. `customer_deletion_start` opens the deletion request and, in the same transaction, signs every device out,
 * voids live codes, cancels open requests and exports; the service queues the one erasure routine as the customer.
 * Business accounts (admin, shop team, a password) and a stale sign-in are refused with nothing changed. While the
 * deletion is pending the account can't sign in, ask for an export or join a team. An hourly backstop erases a
 * self-service request whose job was lost, well before the legal due date, and alerts on any deletion near it.
 */
const IP = "203.0.113.51";
const HOUR = 3_600_000;

beforeAll(async () => {
  await ensureBucket();
});

beforeEach(() => {
  alerts.opsAlert.mockClear();
});

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

async function admin(role: AdminScope["role"]): Promise<AdminScope> {
  const user = await makeUser();
  await makeAdmin(user.id, role);
  return mintAdminScope({ userId: user.id, role });
}

/** A customer (no password) of an active shop with a programme, with one live session. */
async function customer() {
  const shop = await makeShop({ status: "active" });
  await makeProgramme(shop.id, 1_000);
  const user = await makeUser({ password: null, name: "Della Leaver" });
  const profile = await makeCustomerProfile(user.id, { fullName: user.name });
  const member = await makeMembership(user.id, shop.id);
  const [session] = await db()
    .insert(sessions)
    .values({ userId: user.id, token: `del_${newId()}`, expiresAt: new Date(Date.now() + HOUR) })
    .returning({ id: sessions.id });
  return {
    user,
    profile,
    shop,
    member,
    sessionId: session?.id ?? "",
    scope: mintCustomerScope({ userId: user.id }),
  };
}
type Customer = Awaited<ReturnType<typeof customer>>;

const start = (c: Customer, sessionCreatedAt = new Date()) =>
  startOwnDeletion(c.scope, { sessionCreatedAt, ip: IP });

const ownRequests = (userId: string) =>
  db().select().from(dataRequests).where(eq(dataRequests.userId, userId));

const sessionCount = async (userId: string) =>
  (await db().select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))).length;

async function liveCode(c: Customer): Promise<string> {
  const [reward] = await db()
    .insert(rewards)
    .values({
      membershipId: c.member.id,
      shopId: c.shop.id,
      kind: "main",
      label: "Free flat white",
      ingotNumber: 1,
      rewardsVersion: 1,
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning({ id: rewards.id });
  const code = await transaction(c.scope, (tx) => createRedemptionCode(c.scope, reward!.id, tx));
  return code.codeId;
}

async function readyExport(userId: string): Promise<string> {
  const id = newId();
  const finishedAt = new Date(Date.now() - HOUR);
  await db()
    .insert(dataRequests)
    .values({
      id,
      userId,
      kind: "export",
      source: "self",
      requestedBy: userId,
      requestedAt: new Date(Date.now() - 2 * HOUR),
      dueAt: new Date(),
      status: "ready",
      finishedAt,
      fileKey: dsarFileKey({ userId, id }),
      linkTokenHash: randomBytes(32).toString("hex"),
      linkExpiresAt: new Date(finishedAt.getTime() + 24 * HOUR),
    });
  return id;
}

/** A ready export and its file's key. */
async function storedExport(userId: string): Promise<{ id: string; key: string }> {
  const id = await readyExport(userId);
  return { id, key: dsarFileKey({ userId, id }) };
}

describe("[P5-01] self-service account deletion (plan §2)", () => {
  it("starts in one go: every device signed out, codes voided, requests and exports ended, the erasure queued", async () => {
    const c = await customer();
    await approvedVisit(c.member, { amountPence: 380, items: ["Mocha"] });
    const ledgerBefore = await db()
      .select({ id: ledgerEntries.id, points: ledgerEntries.points })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.membershipId, c.member.id));
    expect(ledgerBefore.length).toBeGreaterThan(0);

    const pushEndpoint = `https://fcm.googleapis.com/fcm/send/della-${newId()}`;
    await db()
      .insert(pushSubscriptions)
      .values({
        userId: c.user.id,
        sessionId: c.sessionId,
        endpoint: pushEndpoint,
        p256dh: `B${"a".repeat(86)}`,
        auth: "b".repeat(22),
      });
    const codeId = await liveCode(c);
    await transaction(c.scope, (tx) =>
      requestPoints(
        c.scope,
        { shopId: c.shop.id, idempotencyKey: newId(), clientRequestedAt: null },
        tx,
      ),
    );
    const exportReady = await readyExport(c.user.id);
    const exportPending = await requestOwnDataExport(c.scope, { ip: IP });

    const started = await start(c);
    expect(started.status).toBe("started");

    expect(await sessionCount(c.user.id)).toBe(0);
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, c.user.id)),
    ).toEqual([]);
    const [code] = await db().select().from(redemptionCodes).where(eq(redemptionCodes.id, codeId));
    expect(code).toMatchObject({ status: "voided", voidReason: "erased" });
    const open = await db()
      .select({ status: pointRequests.status })
      .from(pointRequests)
      .where(eq(pointRequests.userId, c.user.id));
    // The visit's own request stays approved; the open one is cancelled.
    expect(open.map((r) => r.status).sort()).toEqual(["approved", "cancelled"]);

    const rows = await ownRequests(c.user.id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(exportPending.request.id)?.status).toBe("cancelled");
    expect(byId.get(exportReady)).toMatchObject({
      status: "ready",
      linkTokenHash: null,
      linkExpiresAt: null,
    });
    const deletion = byId.get(started.requestId);
    expect(deletion).toMatchObject({
      kind: "deletion",
      source: "self",
      requestedBy: c.user.id,
      status: "pending",
    });
    // The legal deadline: one calendar month (the guard sets it, never the caller).
    expect(deletion!.dueAt.getTime() - deletion!.requestedAt.getTime()).toBeGreaterThan(
      27 * 24 * HOUR,
    );

    const queued = await db()
      .select()
      .from(outbox)
      .where(and(eq(outbox.queue, "exports"), eq(outbox.jobName, "customer-erase")));
    const mine = queued.filter((o) => JSON.stringify(o.payload).includes(started.requestId));
    expect(mine).toHaveLength(1);
    expect(mine[0]?.payload).toEqual({ v: 1, data: { requestId: started.requestId } });

    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "customer.deletion_requested"), eq(auditLogs.entityId, c.user.id)),
      );
    expect(entry?.meta).toEqual({ requestId: started.requestId });
    expect(JSON.stringify(entry)).not.toContain(c.user.email);

    // The one erasure routine, as the customer who asked: ledger rows and their totals stay (pseudonymous).
    const erased = await runCustomerEraseJob({ requestId: started.requestId }, c.scope);
    expect(erased).toMatchObject({ requestId: started.requestId, erased: true });
    const [account] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(account?.erasedAt).not.toBeNull();
    expect(account?.email).not.toContain("della");
    const ledgerAfter = await db()
      .select({ id: ledgerEntries.id, points: ledgerEntries.points })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.membershipId, c.member.id));
    expect(ledgerAfter).toEqual(ledgerBefore);
    const [completed] = await db()
      .select()
      .from(dataRequests)
      .where(eq(dataRequests.id, started.requestId));
    expect(completed?.status).toBe("completed");
  });

  it("refuses business accounts and a stale sign-in, and changes nothing", async () => {
    const stale = await customer();
    const reauth = await appError(() =>
      start(stale, new Date(Date.now() - (DELETION_FRESH_SIGN_IN_MIN + 1) * 60_000)),
    );
    expect(reauth.code).toBe("REAUTH_REQUIRED");
    expect(reauth.message).toBe(ACCOUNT_DELETION_MESSAGES.reauth);

    const adminUser = await customer();
    await makeAdmin(adminUser.user.id, "support");

    const soleOwner = await customer();
    const ownShop = await makeShop({ status: "active" });
    await makeStaff(ownShop.id, soleOwner.user.id, "owner");

    const coOwner = await customer();
    const sharedShop = await makeShop({ status: "active" });
    await makeStaff(sharedShop.id, coOwner.user.id, "owner");
    await makeStaff(sharedShop.id, (await makeUser()).id, "owner");

    const staffer = await customer();
    const team = await makeShop({ status: "active" });
    await makeStaff(team.id, (await makeUser()).id, "owner");
    await makeStaff(team.id, staffer.user.id, "staff");

    const withPassword = await customer();
    const pw = await makeUser(); // a credential account row, as a staff invite's enrolment leaves
    await db().execute(
      sql`UPDATE accounts SET user_id = ${withPassword.user.id} WHERE user_id = ${pw.id}`,
    );

    // Joining a team signs the account out (0006): each case gets a live session again before it tries.
    const live = async (c: Customer) => {
      await db().delete(sessions).where(eq(sessions.userId, c.user.id));
      await db()
        .insert(sessions)
        .values({
          userId: c.user.id,
          token: `del_${newId()}`,
          expiresAt: new Date(Date.now() + HOUR),
        });
    };
    const cases: Array<[Customer, string]> = [
      [adminUser, ACCOUNT_DELETION_MESSAGES.team],
      [soleOwner, ACCOUNT_DELETION_MESSAGES.soleOwner],
      [coOwner, ACCOUNT_DELETION_MESSAGES.team],
      [staffer, ACCOUNT_DELETION_MESSAGES.team],
      [withPassword, ACCOUNT_DELETION_MESSAGES.team],
    ];
    for (const [c] of cases) await live(c);
    for (const [c, message] of cases) {
      const err = await appError(() => start(c));
      expect(err.code, c.user.name).toBe("CONFLICT");
      expect(err.message).toBe(message);
    }
    for (const c of [stale, ...cases.map(([c]) => c)]) {
      expect(await ownRequests(c.user.id)).toEqual([]);
      expect(await sessionCount(c.user.id)).toBe(1);
    }
  });

  it("the pages' sole-owner check: only the one owner of an open shop, read only, and the policy still refuses", async () => {
    const principalOf = (userId: string) =>
      loadPrincipal({ userId, mfaVerified: false, sessionCreatedAt: new Date() });
    const seat = async (status: "active" | "closed", role: "owner" | "staff", others = 0) => {
      const c = await customer();
      const shop = await makeShop({ status: "active" });
      await makeStaff(shop.id, c.user.id, role);
      for (let i = 0; i < others; i += 1) await makeStaff(shop.id, (await makeUser()).id, "owner");
      if (status === "closed") await setShopStatus(shop.id, "closed");
      return { c, shop };
    };
    const sole = await seat("active", "owner");
    const shared = await seat("active", "owner", 1);
    const staffer = await seat("active", "staff", 1);
    const closed = await seat("closed", "owner");
    // One shared shop and one of their own: still the only owner of a shop.
    const both = await seat("active", "owner", 1);
    await makeStaff((await makeShop({ status: "active" })).id, both.c.user.id, "owner");
    const cases = [
      [sole, true],
      [shared, false],
      [staffer, false],
      [closed, false],
      [both, true],
    ] as const;
    for (const [i, [s, expected]] of cases.entries()) {
      const p = await principalOf(s.c.user.id);
      expect(await isSoleOwner(p), `case ${String(i)}`).toBe(expected);
      expect(decideAccountDeletion(p).ok).toBe(false);
      expect(await ownRequests(s.c.user.id)).toEqual([]);
    }
    // An admin gets the team message; a stale or made-up seat shows nothing (RLS re-checks it).
    const p = await principalOf(sole.c.user.id);
    expect(await isSoleOwner({ ...p, adminRole: "support" })).toBe(false);
    const outsider = await customer();
    expect(await isSoleOwner({ ...p, userId: outsider.user.id })).toBe(false);
  });

  it("a closed shop's seat doesn't hold the account back (as erasure keeps a closed shop's last owner)", async () => {
    const c = await customer();
    const closed = await makeShop({ status: "active" });
    await makeStaff(closed.id, c.user.id, "owner");
    await setShopStatus(closed.id, "closed");
    expect((await start(c)).status).toBe("started");
  });

  it("two tabs at once open one request; alongside an admin's open request it uses that one; one erasure", async () => {
    const c = await customer();
    const [a, b] = await Promise.all([start(c), start(c)]);
    expect(a.requestId).toBe(b.requestId);
    expect([a.status, b.status].sort()).toEqual(["pending", "started"]);
    expect((await ownRequests(c.user.id)).filter((r) => r.kind === "deletion")).toHaveLength(1);

    const [first, second] = await Promise.all([
      runCustomerEraseJob({ requestId: a.requestId }, c.scope),
      runCustomerEraseJob({ requestId: a.requestId }, c.scope),
    ]);
    expect([first, second].filter((r) => "erased" in r)).toHaveLength(1);
    const erasures = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "customer.erase"), eq(auditLogs.entityId, c.user.id)));
    expect(erasures).toHaveLength(1);

    const d = await customer();
    const support = await admin("support");
    const opened = await openCustomerDataRequest(support, {
      userId: d.user.id,
      kind: "deletion",
      ip: IP,
    });
    const mine = await start(d);
    expect(mine).toEqual({ status: "pending", requestId: opened.request.id });
    expect(await sessionCount(d.user.id)).toBe(0);
  });

  it("while pending: no sign-in, no export, no team seat", async () => {
    const c = await customer();
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, c.user.id));
    await db()
      .insert(twoFactors)
      .values({ id: newId(), userId: c.user.id, secret: "s", backupCodes: "b", verified: true });
    expect(await accountSignInBlock(c.user.id)).toBeNull();
    await start(c);

    expect(await accountSignInBlock(c.user.id)).toBe("deleting");
    const exportErr = await appError(() => requestOwnDataExport(c.scope, { ip: IP }));
    expect(exportErr.code).toBe("CONFLICT");

    const shop = await makeShop();
    const inviter = await makeUser();
    await makeStaff(shop.id, inviter.id, "owner");
    const tokenHash = randomBytes(32).toString("base64url").slice(0, 43);
    await db()
      .insert(staffInvites)
      .values({
        id: newId(),
        shopId: shop.id,
        email: c.user.email,
        role: "owner",
        perAwardLimit: null,
        tokenHash,
        expiresAt: new Date(Date.now() + 86_400_000),
        invitedBy: inviter.id,
      });
    const auth = authScope("test: staff invite accept while deleting");
    const accepted = await transaction(auth, (tx) =>
      acceptInviteRow(
        auth,
        { tokenHash, userId: c.user.id, sessionId: newId(), mfa: true, staffId: newId() },
        tx,
      ),
    );
    expect(accepted.status).toBe("wrong_account");
    // An admin's pending deletion request doesn't lock the person out (it waits for "Erase now").
    const other = await customer();
    await openCustomerDataRequest(await admin("support"), {
      userId: other.user.id,
      kind: "deletion",
      ip: IP,
    });
    expect(await accountSignInBlock(other.user.id)).toBeNull();
  });

  it("RLS: the web role can't insert a deletion request for itself; only the definer does", async () => {
    const c = await customer();
    await expect(
      withScope(c.scope, (q) =>
        q.insert(dataRequests).values({
          id: newId(),
          userId: c.user.id,
          kind: "deletion",
          source: "self",
          requestedBy: c.user.id,
          dueAt: new Date(),
        }),
      ),
    ).rejects.toThrow();
    // The definer refuses any scope but a signed-in customer's.
    await expect(
      withScope(systemScope("test: deletion start as system"), (q) =>
        q.execute(sql`SELECT * FROM public.customer_deletion_start(${newId()}::uuid)`),
      ),
    ).rejects.toHaveProperty("cause.code", "42501");
  });

  it("the definer's shape: SECURITY DEFINER, search_path pinned, owned by moz_deletion_start, EXECUTE for moz_app only", async () => {
    const [fn] = await db().execute<{
      secdef: boolean;
      config: string[] | null;
      owner: string;
      args: string;
    }>(sql`SELECT p.prosecdef AS secdef, p.proconfig AS config, pg_get_userbyid(p.proowner) AS owner,
                  pg_get_function_identity_arguments(p.oid) AS args
             FROM pg_proc p WHERE p.proname = 'customer_deletion_start'`);
    expect(fn).toMatchObject({ secdef: true, owner: "moz_deletion_start", args: "p_request uuid" });
    expect(fn?.config).toEqual(["search_path=pg_catalog, public, pg_temp"]);
    const grants = await db().execute<{ grantee: string }>(
      sql`SELECT grantee FROM information_schema.routine_privileges
           WHERE routine_name = 'customer_deletion_start' AND privilege_type = 'EXECUTE'
             AND grantee NOT IN ('moz_deletion_start', current_user)`,
    );
    expect(grants.map((g) => g.grantee)).toEqual(["moz_app"]);
    const [role] = await db().execute<{ login: boolean; bypass: boolean; superuser: boolean }>(
      sql`SELECT rolcanlogin AS login, rolbypassrls AS bypass, rolsuper AS superuser
            FROM pg_roles WHERE rolname = 'moz_deletion_start'`,
    );
    expect(role).toEqual({ login: false, bypass: false, superuser: false });
  });
});

describe("[P5-01] deletion backstop (plan §2 [3] [12])", () => {
  const sys = systemScope("test: deletions backstop");
  const lastSweepAudit = async () =>
    (
      await db()
        .select({ meta: auditLogs.meta })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, "system.sweep"),
            sql`${auditLogs.meta}->>'job' = 'deletions-backstop'`,
          ),
        )
        .orderBy(desc(auditLogs.at))
        .limit(1)
    )[0]?.meta;

  it("erases a self-service request whose job was lost, an hour on, well before the due date", async () => {
    const c = await customer();
    const { requestId } = await start(c);
    // The queued job is lost (e.g. the outbox row went with a bad restore).
    const lost = await db().execute(
      sql`DELETE FROM outbox WHERE payload->'data'->>'requestId' = ${requestId} RETURNING id`,
    );
    expect([...lost]).toHaveLength(1);

    expect((await sweepPendingDeletions(sys, new Date(Date.now() + 30 * 60_000))).erased).toBe(0);
    // Other tests' requests in this database may be erased too: only this one is checked.
    const later = await sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR));
    expect(later.erased).toBeGreaterThanOrEqual(1);
    const [row] = await db().select().from(dataRequests).where(eq(dataRequests.id, requestId));
    expect(row?.status).toBe("completed");
    expect(row!.finishedAt!.getTime()).toBeLessThan(row!.dueAt.getTime());
    const [account] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(account?.erasedAt).not.toBeNull();
    const [entry] = await db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "customer.erase"), eq(auditLogs.entityId, c.user.id)));
    expect(entry?.meta).toMatchObject({ requestId, byKind: "system" });
    // Run again: nothing left to do.
    expect((await sweepPendingDeletions(sys, new Date(Date.now() + 3 * HOUR))).erased).toBe(0);
  });

  it("storage failing once after the erasure: the run fails, and the next run deletes the files left behind", async () => {
    const c = await customer();
    const { id: exportId, key } = await storedExport(c.user.id);
    const { requestId } = await start(c);
    const fileKey = async () =>
      (await db().select().from(dataRequests).where(eq(dataRequests.id, exportId)))[0]?.fileKey;
    const remove = vi
      .spyOn(privateStorage, "delete")
      .mockRejectedValueOnce(new Error(`storage down: ${key}`));
    try {
      await expect(sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR))).rejects.toThrow(
        /^deletions-backstop: 1 request\(s\) failed$/,
      );
      const [row] = await db().select().from(dataRequests).where(eq(dataRequests.id, requestId));
      expect(row?.status).toBe("completed");
      expect(await fileKey()).toBe(key);

      const next = await sweepPendingDeletions(sys, new Date(Date.now() + 3 * HOUR));
      expect(next.files).toBeGreaterThanOrEqual(1);
      expect(await fileKey()).toBeNull();
      expect(remove).toHaveBeenLastCalledWith(key);
      expect((await sweepPendingDeletions(sys, new Date(Date.now() + 4 * HOUR))).files).toBe(0);
    } finally {
      remove.mockRestore();
    }
  });

  it("the oldest request always failing: the next one is still erased and the due-date alert still goes", async () => {
    const bad = await customer();
    const good = await customer();
    const { key: failing } = await storedExport(bad.user.id);
    await start(bad);
    const newer = await start(good);
    const waiting = await customer();
    const opened = await openCustomerDataRequest(await admin("support"), {
      userId: waiting.user.id,
      kind: "deletion",
      ip: IP,
    });
    const [due] = await db()
      .select()
      .from(dataRequests)
      .where(eq(dataRequests.id, opened.request.id));
    const now = new Date(due!.dueAt.getTime() - 4 * 24 * HOUR);

    const real = privateStorage.delete.bind(privateStorage);
    const remove = vi
      .spyOn(privateStorage, "delete")
      .mockImplementation((k) =>
        k === failing ? Promise.reject(new Error("storage down")) : real(k),
      );
    try {
      for (let run = 0; run < 2; run += 1) {
        alerts.opsAlert.mockClear();
        await expect(sweepPendingDeletions(sys, now)).rejects.toThrow("1 request(s) failed");
        const overdue = alerts.opsAlert.mock.calls.filter(([kind]) => kind === "erasure.overdue");
        expect(overdue).toHaveLength(1);
        const [row] = await db()
          .select()
          .from(dataRequests)
          .where(eq(dataRequests.id, newer.requestId));
        expect(row?.status).toBe("completed");
      }
    } finally {
      remove.mockRestore();
    }
    // Storage is back: the files go, and later tests start clean.
    await sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR));
  });

  it("[P5-14] 26 accounts whose files always fail don't hold back a newer one, in either step of the sweep", async () => {
    const failing = new Set<string>();
    for (let i = 0; i < 26; i += 1) {
      const c = await customer();
      failing.add((await storedExport(c.user.id)).key);
      await start(c);
    }
    const newer = await customer();
    const last = await storedExport(newer.user.id);
    const { requestId } = await start(newer);
    const row = async (id: string) =>
      (await db().select().from(dataRequests).where(eq(dataRequests.id, id)))[0];

    let allDown = true;
    const real = privateStorage.delete.bind(privateStorage);
    const remove = vi
      .spyOn(privateStorage, "delete")
      .mockImplementation((k) =>
        allDown || failing.has(k) ? Promise.reject(new Error("storage down")) : real(k),
      );
    try {
      // Erasing: the 27th request is reached in the same run. Each account is erased though its files stayed, and the
      // summary says both.
      await expect(
        sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR)),
      ).rejects.toMatchObject({
        message: "deletions-backstop: 27 request(s) failed",
        counts: { erased: 27, failed: 27, files: 0 },
      });
      expect((await row(requestId))?.status).toBe("completed");
      expect((await row(last.id))?.fileKey).toBe(last.key);
      // Tidying: so are its files, though 26 older accounts still fail.
      allDown = false;
      await expect(
        timedSweep("deletions-backstop", () =>
          sweepPendingDeletions(sys, new Date(Date.now() + 3 * HOUR)),
        ),
      ).rejects.toThrow("26 request(s) failed");
      expect((await row(last.id))?.fileKey).toBeNull();
      // The failed run still has its audit row, for the file it did remove.
      expect(await lastSweepAudit()).toMatchObject({ files: 1, failed: 26, incomplete: true });
    } finally {
      remove.mockRestore();
    }
    expect((await sweepPendingDeletions(sys, new Date(Date.now() + 4 * HOUR))).files).toBe(26);
  });

  it("[P5-14] leftover files removed before one fails are counted", async () => {
    const c = await customer();
    await storedExport(c.user.id);
    await storedExport(c.user.id);
    await start(c);
    const real = privateStorage.delete.bind(privateStorage);
    const remove = vi.spyOn(privateStorage, "delete").mockRejectedValue(new Error("storage down"));
    try {
      await expect(sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR))).rejects.toThrow();
      remove.mockImplementationOnce(real); // one of the two goes, then storage fails again
      await expect(
        sweepPendingDeletions(sys, new Date(Date.now() + 3 * HOUR)),
      ).rejects.toMatchObject({ counts: { erased: 0, files: 1, failed: 1 } });
    } finally {
      remove.mockRestore();
    }
    expect((await sweepPendingDeletions(sys, new Date(Date.now() + 4 * HOUR))).files).toBe(1);
  });

  it.each(["receipt", "listing"] as const)(
    "[P5-14] a %s photo left behind when storage failed goes with the next run, which writes its audit row",
    async (purpose) => {
      const c = await customer();
      const ref = {
        id: newId(),
        purpose,
        shopId: purpose === "receipt" ? c.shop.id : null,
      };
      const key = `${variantPrefixOf(ref)}0123456789abcdef-640.webp`;
      await db()
        .insert(uploads)
        .values({
          ...ref,
          ownerUserId: purpose === "listing" ? c.user.id : null,
          requestedBy: c.user.id,
          contentType: "image/jpeg",
          size: 5,
          status: "ready",
          expiresAt: new Date(Date.now() + HOUR),
          etag: "etag",
          submittedAt: new Date(),
          processedAt: new Date(),
          attachedAt: new Date(),
          variants: [{ format: "webp", width: 640, height: 480, key }],
        });
      if (purpose === "receipt") {
        const { receiptId } = await approvedVisit(c.member, { amountPence: 380 });
        await db()
          .update(receipts)
          .set({ photoUploadId: ref.id })
          .where(eq(receipts.id, receiptId));
      }
      await privateStorage.put(key, Buffer.from("photo"), "image/webp");
      await start(c);
      const status = async () =>
        (await db().select().from(uploads).where(eq(uploads.id, ref.id)))[0]?.status;

      const remove = vi
        .spyOn(privateStorage, "deletePrefix")
        .mockRejectedValueOnce(new Error("storage down"));
      try {
        await expect(sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR))).rejects.toThrow(
          "1 request(s) failed",
        );
      } finally {
        remove.mockRestore();
      }
      const [account] = await db().select().from(users).where(eq(users.id, c.user.id));
      expect(account?.erasedAt).not.toBeNull();
      expect(await status()).toBe("ready");
      expect(await privateStorage.exists(key)).toBe(true);

      const run = () => sweepPendingDeletions(sys, new Date(Date.now() + 3 * HOUR));
      expect(await timedSweep("deletions-backstop", run)).toMatchObject({ erased: 0, files: 1 });
      expect(await status()).toBe("discarded");
      expect(await privateStorage.exists(key)).toBe(false);
      expect(await lastSweepAudit()).toMatchObject({ erased: 0, files: 1 });
      expect((await run()).files).toBe(0);
    },
  );

  it("never erases an admin's request (it waits for Erase now) but alerts from five days before its due date", async () => {
    const c = await customer();
    const opened = await openCustomerDataRequest(await admin("support"), {
      userId: c.user.id,
      kind: "deletion",
      ip: IP,
    });
    const [row] = await db()
      .select()
      .from(dataRequests)
      .where(eq(dataRequests.id, opened.request.id));
    const dueAt = row!.dueAt.getTime();

    await sweepPendingDeletions(sys, new Date(dueAt - 6 * 24 * HOUR));
    const early = alerts.opsAlert.mock.calls.filter(([kind]) => kind === "erasure.overdue");
    expect(JSON.stringify(early)).not.toContain(opened.request.id);

    await sweepPendingDeletions(sys, new Date(dueAt - 4 * 24 * HOUR));
    const overdue = alerts.opsAlert.mock.calls.filter(([kind]) => kind === "erasure.overdue");
    expect(overdue).toHaveLength(1);
    const detail = overdue[0]?.[1] as { requestIds: string[]; count: number } | undefined;
    expect(detail?.requestIds).toContain(opened.request.id);
    expect(detail?.count).toBe(detail?.requestIds.length);
    const [still] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(still?.erasedAt).toBeNull();
  });

  it("[P5-14] confirmed alongside an admin's request: no sign-in, and a lost job is swept an hour after the confirm", async () => {
    const c = await customer();
    const support = await admin("support");
    // Opened by support ten days ago, so an hour from the request is long past.
    const requestedAt = new Date(Date.now() - 10 * 24 * HOUR);
    const requestId = newId();
    await db().insert(dataRequests).values({
      id: requestId,
      userId: c.user.id,
      kind: "deletion",
      source: "admin",
      requestedBy: support.userId,
      requestedAt,
      dueAt: requestedAt,
    });
    const read = async () =>
      (await db().select().from(dataRequests).where(eq(dataRequests.id, requestId)))[0]!;
    const before = await read();
    // Not confirmed by the customer: they can sign in, and it waits for "Erase now".
    expect(before.selfConfirmedAt).toBeNull();
    expect(await accountSignInBlock(c.user.id)).toBeNull();
    await sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR));
    expect((await read()).status).toBe("pending");

    expect(await start(c)).toEqual({ status: "pending", requestId });
    const confirmed = await read();
    expect(confirmed.selfConfirmedAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    // Still the admin's request, with its own dates.
    expect(confirmed).toMatchObject({
      source: "admin",
      requestedBy: support.userId,
      requestedAt: before.requestedAt,
      dueAt: before.dueAt,
      status: "pending",
    });
    expect(await accountSignInBlock(c.user.id)).toBe("deleting");
    expect(await hasPendingSelfDeletion(sys, c.user.id)).toBe(true);
    // A second tab changes nothing.
    await start(c);
    expect((await read()).selfConfirmedAt).toEqual(confirmed.selfConfirmedAt);

    await db().execute(sql`DELETE FROM outbox WHERE payload->'data'->>'requestId' = ${requestId}`);
    await sweepPendingDeletions(sys, new Date(Date.now() + 30 * 60_000));
    expect((await read()).status).toBe("pending");
    await sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR));
    expect((await read()).status).toBe("completed");
    const [account] = await db().select().from(users).where(eq(users.id, c.user.id));
    expect(account?.erasedAt).not.toBeNull();
  });

  it("[P5-14] an admin's Erase now still finishes a request the customer confirmed", async () => {
    const c = await customer();
    const owner = await admin("owner");
    const opened = await openCustomerDataRequest(owner, {
      userId: c.user.id,
      kind: "deletion",
      ip: IP,
    });
    await start(c);
    expect(await runCustomerEraseJob({ requestId: opened.request.id }, owner)).toMatchObject({
      erased: true,
    });
    expect(await runCustomerEraseJob({ requestId: opened.request.id }, c.scope)).toMatchObject({
      already: true,
    });
  });

  it("[P5-14] Erase now and the customer's confirm at the same moment: neither blocks the other for good", async () => {
    const c = await customer();
    const owner = await admin("owner");
    const { request } = await openCustomerDataRequest(owner, {
      userId: c.user.id,
      kind: "deletion",
      ip: IP,
    });
    // The erasure takes the request first, then the account. The confirm waits for the request before it takes
    // the account, so it can't hold one while waiting for the other.
    const confirm = await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM data_requests WHERE id = ${request.id} FOR UPDATE`);
      const waiting = start(c);
      await vi.waitFor(async () => {
        const [row] = await db().execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
             AND wait_event_type = 'Lock' AND query ILIKE '%customer_deletion_start%'`);
        expect(row?.n).toBe(1);
      });
      await tx.execute(sql`SELECT id FROM users WHERE id = ${c.user.id} FOR UPDATE NOWAIT`);
      return { waiting };
    });
    expect(await confirm.waiting).toEqual({ status: "pending", requestId: request.id });
  });

  it("[P5-14] only the customer's own confirm writes self_confirmed_at, once", async () => {
    const c = await customer();
    const support = await admin("support");
    const values = {
      id: newId(),
      userId: c.user.id,
      kind: "deletion" as const,
      source: "admin" as const,
      requestedBy: support.userId,
      dueAt: new Date(),
    };
    await expect(
      withScope(support, (q) =>
        q.insert(dataRequests).values({ ...values, selfConfirmedAt: new Date() }),
      ),
    ).rejects.toHaveProperty("cause.code", "42501");
    // Nor the worker, or the tables' owner: nobody confirms on the customer's behalf.
    const preset = { ...values, selfConfirmedAt: new Date() };
    await expect(
      withScope(sys, (q) => q.insert(dataRequests).values(preset)),
    ).rejects.toHaveProperty("cause.code", "42501");
    await expect(db().insert(dataRequests).values(preset)).rejects.toHaveProperty(
      "cause.code",
      "42501",
    );
    await withScope(support, (q) => q.insert(dataRequests).values(values));
    const set = (at: Date | null) =>
      withScope(sys, (q) =>
        q.update(dataRequests).set({ selfConfirmedAt: at }).where(eq(dataRequests.id, values.id)),
      );
    await expect(set(new Date())).rejects.toHaveProperty("cause.code", "42501");
    await start(c);
    await expect(set(null)).rejects.toHaveProperty("cause.code", "42501");
  });

  it("the sweep erases only requests the customer opened themself (source self, requested by the account)", async () => {
    const c = await customer();
    const { requestId } = await start(c);
    const support = await admin("support");
    const other = await customer();
    const theirs = await openCustomerDataRequest(support, {
      userId: other.user.id,
      kind: "deletion",
      ip: IP,
    });
    await sweepPendingDeletions(sys, new Date(Date.now() + 2 * HOUR));
    const rows = await db()
      .select({ id: dataRequests.id, status: dataRequests.status })
      .from(dataRequests)
      .where(inArray(dataRequests.id, [requestId, theirs.request.id]));
    expect(new Map(rows.map((r) => [r.id, r.status]))).toEqual(
      new Map([
        [requestId, "completed"],
        [theirs.request.id, "pending"],
      ]),
    );
  });
});
