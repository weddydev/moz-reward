import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  DEVICE_LOOKBACK_DAYS,
  scheduleSignInSignal,
  setDeviceTestContext,
  settleDeviceSignals,
} from "@/server/auth/device-signal";
import { mintCustomerScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { closeDbPools, setDbProcess, testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  fraudFlags,
  outbox,
  pointRequests,
  sessions,
  shopStaff,
} from "@/server/db/schema";
import { AWARD_SAME_DEVICE, checkAward } from "@/server/jobs/fraud-award-check";
import { poolFor, transaction } from "@/server/repos/_base";
import { readAwardParties } from "@/server/repos/fraud";
import { approveRequest, ownerApprove } from "@/server/services/approvals";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { explainAs, recordStatements, unkeyedScans } from "../support/explain";

/**
 * P1-12 same-device flag (PRODUCT §5, §16): an award from a team member to a customer account seen on the same
 * device succeeds but raises a fraud flag. The approval writes a `fraud:award-check` outbox row in its own
 * transaction; the job asks the database how many hashed device signals (browser family + IP hash, P4-08 C-102:
 * they survive sign-out) the approver and the customer share, and records a flag holding ids and counts only. The
 * session comparison (`shared_device_sessions`) stays for the referral rule (P3-11) and keeps its own tests here.
 */

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SHOP_IP = "203.0.113.9";

type SessionOpts = {
  ip?: string | null;
  userAgent?: string | null;
  expiresAt?: Date;
  lastActive?: Date;
};

const DAY = 86_400_000;

/** The tables that grow with use (C-312): every read of them must be a keyed lookup. */
const GROWN = ["ledger_entries", "receipts", "point_requests", "memberships"] as const;

async function addSession(userId: string, opts: SessionOpts = {}): Promise<void> {
  await db()
    .insert(sessions)
    .values({
      userId,
      token: `t_${newId()}`,
      ipAddress: opts.ip === undefined ? SHOP_IP : opts.ip,
      userAgent: opts.userAgent === undefined ? IPHONE : opts.userAgent,
      expiresAt: opts.expiresAt ?? new Date(Date.now() + DAY),
      // set_updated_at() runs on UPDATE only, so an insert can place "last active" in the past.
      ...(opts.lastActive ? { createdAt: opts.lastActive, updatedAt: opts.lastActive } : {}),
    });
}

/**
 * P4-08 (C-102): the award check reads hashed device signals, not sessions. A sign-in on a device (the auth hook's
 * capture, behind Caddy as on staging), settled before the check runs.
 */
async function signIn(
  userId: string,
  opts: { ip?: string | null; userAgent?: string } = {},
): Promise<void> {
  const ip = opts.ip === undefined ? SHOP_IP : opts.ip;
  setDeviceTestContext({ trusted: "caddy" });
  scheduleSignInSignal(
    userId,
    new Headers({
      "user-agent": opts.userAgent ?? IPHONE,
      ...(ip ? { "x-forwarded-for": ip } : {}),
    }),
    // A full sign-in (a team member past the second factor).
    { mfaVerified: true },
  );
  await settleDeviceSignals();
  setDeviceTestContext(undefined);
}

afterEach(async () => {
  await settleDeviceSignals();
  setDeviceTestContext(undefined);
});

/** A shop, its owner (the approver) and a member. Team rows first: a staff change deletes that user's sessions. */
async function world() {
  const [shop, ownerUser, customerUser] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([makeStaff(shop.id, ownerUser.id, "owner"), makeProgramme(shop.id, 1_000)]);
  const member = await makeMembership(customerUser.id, shop.id);
  const owner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
  return { shop, member, owner, ownerUser, customerUser };
}

const flagsFor = (receiptId: string) =>
  db()
    .select()
    .from(fraudFlags)
    .where(and(eq(fraudFlags.entity, "receipt"), eq(fraudFlags.entityId, receiptId)));

const flagAudits = (receiptId: string) =>
  db()
    .select({ actorRole: auditLogs.actorRole, meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "fraud_flag.raise"), eq(auditLogs.entityId, receiptId)));

const checkRows = (requestId: string) =>
  db()
    .select({ payload: outbox.payload, scopeKind: outbox.scopeKind, shopId: outbox.scopeShopId })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "fraud"),
        eq(outbox.jobName, "award-check"),
        sql`${outbox.payload} -> 'data' ->> 'requestId' = ${requestId}`,
      ),
    );

/**
 * Runs `fn` with the pools a real worker process opens (app + system, no auth pool, DB_POOL_MAX.worker), then
 * closes them and puts the test process's pools back. The test process holds every pool, which hid MOZREWARDS-E.
 */
async function asWorkerProcess<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { __mozDbs?: unknown; __mozDbProcess?: unknown };
  const saved = { dbs: g.__mozDbs, kind: g.__mozDbProcess };
  g.__mozDbs = undefined;
  g.__mozDbProcess = undefined;
  setDbProcess("worker");
  try {
    return await fn();
  } finally {
    await closeDbPools();
    g.__mozDbs = saved.dbs;
    g.__mozDbProcess = saved.kind;
  }
}

/** moz_worker / moz_app / moz_auth: may this role call the count function? */
const canExecute = async (role: string): Promise<boolean> => {
  const rows = await db().execute<{ ok: boolean }>(
    sql`SELECT has_function_privilege(${role}, 'public.shared_device_sessions(uuid, uuid)', 'EXECUTE') AS ok`,
  );
  return rows[0]?.ok === true;
};

async function pendingRequest(member: { id: string; userId: string; shopId: string }) {
  const [request] = await db()
    .insert(pointRequests)
    .values({
      membershipId: member.id,
      userId: member.userId,
      shopId: member.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 60_000),
    })
    .returning({ id: pointRequests.id });
  if (!request) throw new Error("no request");
  return request.id;
}

describe("[P1-12] fraud:award-check outbox", () => {
  it("[P1-12] the approval writes one award-check row (ids only) under the approver's scope", async () => {
    const w = await world();
    const { receiptId, requestId } = await approvedVisit(w.member, { amountPence: 450 });
    expect(await checkRows(requestId)).toEqual([
      {
        payload: { v: 1, data: { receiptId, requestId } },
        scopeKind: "shop",
        shopId: w.shop.id,
      },
    ]);
  });

  it("[P1-12] a rolled-back approval and an award routed to the owner write no check", async () => {
    const w = await world();
    const rolledBack = await pendingRequest(w.member);
    await expect(
      transaction(w.owner, async (tx) => {
        await approveRequest(w.owner, { requestId: rolledBack, amountPence: 450, items: null }, tx);
        throw new Error("crash before commit");
      }),
    ).rejects.toThrow("crash before commit");
    expect(await checkRows(rolledBack)).toEqual([]);

    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff", { perAwardLimit: 1 });
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    // The rolled-back request is still open (one open request per membership): a second member.
    const other = await makeMembership((await makeUser()).id, w.shop.id);
    const routed = await pendingRequest(other);
    const result = await transaction(staff, (tx) =>
      approveRequest(staff, { requestId: routed, amountPence: 5_000, items: null }, tx),
    );
    expect(result.outcome).toBe("awaiting_owner");
    expect(await checkRows(routed)).toEqual([]);
  });
});

describe("[P1-12] fraud:award-check job", () => {
  it("[P1-12] runs in a worker process, which has no auth pool (staging MOZREWARDS-E)", async () => {
    const w = await world();
    await signIn(w.ownerUser.id);
    await signIn(w.customerUser.id);
    const { receiptId, requestId } = await approvedVisit(w.member);
    expect(await asWorkerProcess(() => checkAward({ receiptId, requestId }, w.owner))).toEqual({
      receiptId,
      flagged: true,
    });
    expect(await flagsFor(receiptId)).toHaveLength(1);
  });

  it("[P1-12] the count function returns 0 for the same user twice and for a missing id (called as moz_worker)", async () => {
    const w = await world();
    await Promise.all([addSession(w.ownerUser.id), addSession(w.customerUser.id)]);
    const worker = poolFor(systemScope("test: call the device count as moz_worker"));
    const count = async (a: string | null, b: string | null): Promise<number | undefined> => {
      const rows = await worker.execute<{ n: number }>(
        sql`SELECT public.shared_device_sessions(${a}::uuid, ${b}::uuid) AS n`,
      );
      return rows[0]?.n;
    };
    expect(await count(w.ownerUser.id, w.customerUser.id)).toBe(1);
    expect(await count(w.ownerUser.id, w.ownerUser.id)).toBe(0);
    expect(await count(null, w.customerUser.id)).toBe(0);
    expect(await count(w.ownerUser.id, null)).toBe(0);
  });

  it("[P1-12] only moz_worker may call the count function; it returns a number and no session data", async () => {
    expect(await canExecute("moz_worker")).toBe(true);
    expect(await canExecute("moz_app")).toBe(false);
    expect(await canExecute("moz_auth")).toBe(false);
    expect(await canExecute("public")).toBe(false);
    const [fn] = await db().execute<{
      result: string;
      definer: boolean;
      owner: string;
      src: string;
    }>(sql`
      SELECT pg_get_function_result(p.oid) AS result, p.prosecdef AS definer, r.rolname AS owner, p.prosrc AS src
        FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
       WHERE p.oid = 'public.shared_device_sessions(uuid, uuid)'::regprocedure`);
    expect(fn).toMatchObject({ result: "integer", definer: true, owner: "moz_rls" });
    // The lookback is fixed in the function (a caller can't widen it) and matches the documented constant.
    expect(DEVICE_LOOKBACK_DAYS).toBe(30);
    expect(fn?.src.match(/make_interval\(days => (\d+)\)/g)).toEqual([
      "make_interval(days => 30)",
      "make_interval(days => 30)",
    ]);
  });

  it("[P4-08] flags an award when approver and customer share a device signal (browser + IP hash)", async () => {
    const w = await world();
    await signIn(w.ownerUser.id);
    await signIn(w.ownerUser.id, { ip: "198.51.100.7", userAgent: WINDOWS });
    await signIn(w.customerUser.id);
    const { receiptId, requestId } = await approvedVisit(w.member);

    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: true,
    });
    const flags = await flagsFor(receiptId);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      rule: AWARD_SAME_DEVICE,
      status: "open",
      details: {
        shopId: w.shop.id,
        requestId,
        membershipId: w.member.id,
        signal: "browser+ip",
        party: "approver",
        matches: 1,
        outsideShop: 1,
      },
    });
    // Ids and counts only: no IP, browser, hash or user id leaves the database.
    const details = JSON.stringify(flags[0]?.details);
    for (const secret of [SHOP_IP, "Safari", w.ownerUser.id, w.customerUser.id]) {
      expect(details).not.toContain(secret);
    }
  });

  it("[P4-08] C-312: every statement of the check uses an index under its own role and RLS, never a ledger scan", async () => {
    const w = await world();
    const { receiptId, requestId } = await approvedVisit(w.member);
    // Fresh statistics of near-empty tables, as an autovacuum may leave them mid-run: the check must not depend on
    // them (KI-373).
    await db().execute(sql.raw(`ANALYZE ${GROWN.join(", ")}`));
    const seen = await recordStatements(() => checkAward({ receiptId, requestId }, w.owner));
    expect(seen.some((s) => s.role === "app" && s.settings?.[0] === "shop")).toBe(true);
    for (const stmt of seen) {
      // Sequential scans off: a read of these tables with no key (a seq scan, or a walk over a whole index) has no
      // index path for its condition under RLS (KI-358: `pr.id::text || ':earn'` kept the ledger's unique index
      // out of the moz_app plan).
      const plan = await explainAs(stmt, { forceIndex: true, grown: GROWN });
      expect(unkeyedScans(plan, GROWN), `${stmt.role}: ${stmt.query}\n${plan}`).toEqual([]);
      // The parties read reaches the earn row through its unique key, not any other ledger index.
      if (stmt.role === "app" && /"ledger_entries"/.test(stmt.query))
        expect(plan).toMatch(
          /Index Scan using ledger_entries_idempotency_key_uq on ledger_entries/,
        );
    }
  });

  it("[P4-08] C-312: the same check still catches a join key that RLS keeps out of the index (KI-358)", async () => {
    const w = await world();
    const { receiptId, requestId } = await approvedVisit(w.member);
    await db().execute(sql.raw(`ANALYZE ${GROWN.join(", ")}`));
    const seen = await recordStatements(() => readAwardParties(w.owner, { receiptId, requestId }));
    const settings = seen.find((s) => s.role === "app")?.settings ?? null;
    const unkeyed = async (key: string) =>
      unkeyedScans(
        await explainAs(
          {
            query: `select l.points from point_requests pr left join ledger_entries l on l.idempotency_key = ${key} where pr.id = $1`,
            params: key.includes("$2") ? [requestId, `${requestId}:earn`] : [requestId],
            role: "app",
            settings,
          },
          { forceIndex: true, grown: GROWN },
        ),
        GROWN,
      );
    // The old join: `uuid::text` isn't leakproof, so the ledger is walked whole; the key as a constant is a probe.
    expect(await unkeyed("pr.id::text || ':earn'")).toEqual([
      expect.stringMatching(/ on ledger_entries l /),
    ]);
    expect(await unkeyed("$2")).toEqual([]);
  });

  it("[P4-08] C-312: the parties read finds the earn row when the job's request id arrives in upper case", async () => {
    const w = await world();
    const { receiptId, requestId } = await approvedVisit(w.member);
    const lower = await readAwardParties(w.owner, { receiptId, requestId });
    const upper = await readAwardParties(w.owner, {
      receiptId,
      requestId: requestId.toUpperCase(),
    });
    expect(lower?.gold).toBeGreaterThan(0);
    expect(upper?.gold).toBe(lower?.gold);
  });

  it("[P1-12] a retry raises no second flag", async () => {
    const w = await world();
    await signIn(w.ownerUser.id);
    await signIn(w.customerUser.id);
    const { receiptId, requestId } = await approvedVisit(w.member);
    await checkAward({ receiptId, requestId }, w.owner);
    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: true,
    });
    expect(await flagsFor(receiptId)).toHaveLength(1);
    // One audit row for the one flag, written by the worker (ids only).
    expect(await flagAudits(receiptId)).toEqual([
      {
        actorRole: "system",
        meta: { rule: AWARD_SAME_DEVICE, shopId: w.shop.id, party: "approver" },
      },
    ]);
  });

  it("[P1-12] an award routed to the owner checks the staff member who routed it", async () => {
    const w = await world();
    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff", { perAwardLimit: 1 });
    // The owner signs in elsewhere; the routing staff member shares the customer's phone.
    await signIn(w.ownerUser.id, { ip: "198.51.100.7", userAgent: WINDOWS });
    await signIn(staffUser.id);
    await signIn(w.customerUser.id);
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    const requestId = await pendingRequest(w.member);
    const routed = await transaction(staff, (tx) =>
      approveRequest(staff, { requestId, amountPence: 5_000, items: null }, tx),
    );
    expect(routed.outcome).toBe("awaiting_owner");
    const approved = await transaction(w.owner, (tx) => ownerApprove(w.owner, { requestId }, tx));
    if (approved.outcome !== "approved") throw new Error(approved.outcome);

    expect(await checkRows(requestId)).toHaveLength(1);
    expect(await checkAward({ receiptId: approved.receiptId, requestId }, w.owner)).toEqual({
      receiptId: approved.receiptId,
      flagged: true,
    });
    expect((await flagsFor(approved.receiptId))[0]?.details).toMatchObject({
      party: "router",
      matches: 1,
    });
  });

  it.each<
    [string, { ip?: string | null; userAgent?: string }, { ip?: string | null; userAgent?: string }]
  >([
    ["a different IP", {}, { ip: "198.51.100.7" }],
    ["a different browser", {}, { userAgent: WINDOWS }],
    ["no client IP on either side (M4)", { ip: null }, { ip: null }],
  ])("[P4-08] no flag for %s", async (_label, approverDevice, customerDevice) => {
    const w = await world();
    await signIn(w.ownerUser.id, approverDevice);
    await signIn(w.customerUser.id, customerDevice);
    const { receiptId, requestId } = await approvedVisit(w.member);
    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: false,
    });
    expect(await flagsFor(receiptId)).toEqual([]);
  });

  it("[P4-08] no flag when neither side has a device signal (live sessions no longer count)", async () => {
    const w = await world();
    // A shared live session (the P1-12 signal) alone no longer flags: rule 4 reads device signals (C-102).
    await Promise.all([addSession(w.ownerUser.id), addSession(w.customerUser.id)]);
    const { receiptId, requestId } = await approvedVisit(w.member);
    expect(await checkAward({ receiptId, requestId }, w.owner)).toEqual({
      receiptId,
      flagged: false,
    });
  });

  it("[P1-12] skips a receipt its scope can't see, and any scope that isn't the shop's team", async () => {
    const w = await world();
    await signIn(w.ownerUser.id);
    await signIn(w.customerUser.id);
    const { receiptId, requestId } = await approvedVisit(w.member);

    const other = await world();
    expect(await checkAward({ receiptId, requestId }, other.owner)).toEqual({
      receiptId,
      skipped: "not-visible",
    });
    const customer = mintCustomerScope({ userId: w.customerUser.id });
    expect(await checkAward({ receiptId, requestId }, customer)).toEqual({
      receiptId,
      skipped: "not-visible",
    });
    // A payload naming another request than the receipt's is refused, not checked.
    expect(await checkAward({ receiptId, requestId: newId() }, w.owner)).toEqual({
      receiptId,
      skipped: "not-visible",
    });
    expect(await flagsFor(receiptId)).toEqual([]);
  });

  it("[P1-12] the approver removed from the team before the job ran: skipped, no retry", async () => {
    const w = await world();
    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff", { perAwardLimit: 1_000 });
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    const requestId = await pendingRequest(w.member);
    const result = await transaction(staff, (tx) =>
      approveRequest(staff, { requestId, amountPence: 450, items: null }, tx),
    );
    if (result.outcome !== "approved") throw new Error(result.outcome);
    await db()
      .update(shopStaff)
      .set({ active: false })
      .where(and(eq(shopStaff.shopId, w.shop.id), eq(shopStaff.userId, staffUser.id)));
    expect(await checkAward({ receiptId: result.receiptId, requestId }, staff)).toEqual({
      receiptId: result.receiptId,
      skipped: "not-visible",
    });
  });
});
