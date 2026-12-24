import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  approveRequestAction,
  ownerApproveAction,
  rejectRequestAction,
  reverseAwardAction,
  scanAwardAction,
} from "@/features/requests/actions";
import { SHOP_BUSY } from "@/features/requests/db-errors";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintShopScope } from "@/server/authz/scope";
import { DB_POOL_MAX, dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  ledgerEntries,
  memberships,
  notifications,
  pointRequests,
  receipts,
  shopReceiptCounters,
} from "@/server/db/schema";
import { ERROR_MESSAGES } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { approveRequest } from "@/server/services/approvals";
import {
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * C-209 (P2-16; H-88 run 5: 48 × approve INTERNAL under load). Every approval in a shop takes the shop's one
 * receipt-counter row and holds it to COMMIT (gapless numbers). An approval that queues on it past 3 s, or a
 * decision whose statement passes the 5 s web timeout, answers busy (UNAVAILABLE, nothing recorded, the request
 * still open), never INTERNAL; the retry after the lock is free approves with the next gapless number. The 3 s
 * lock cap is transaction-local: no pooled connection keeps it.
 */

const SLOW = 30_000;

async function world() {
  const [shop, ownerUser, stafferUser, customer] = await Promise.all([
    makeShop({ status: "active", name: "Bean There", addressLine1: "1 High St", town: "Leeds" }),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeStaff(shop.id, stafferUser.id, "staff", { perAwardLimit: 200 }),
    makeProgramme(shop.id, 1_000, { earnMode: "per_pound", earnRate: 10 }),
  ]);
  const member = await makeMembership(customer.id, shop.id);
  const as = (userId: string) =>
    loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });
  return {
    shop,
    member,
    customer,
    staff: mintShopScope({ userId: stafferUser.id, shopId: shop.id, role: "staff" }),
    principals: { owner: await as(ownerUser.id), staff: await as(stafferUser.id) },
  };
}
type World = Awaited<ReturnType<typeof world>>;

async function pendingRequest(w: World): Promise<string> {
  const [r] = await db()
    .insert(pointRequests)
    .values({
      membershipId: w.member.id,
      userId: w.member.userId,
      shopId: w.shop.id,
      idempotencyKey: newId(),
      requestedAt: new Date(Date.now() - 60_000),
    })
    .returning({ id: pointRequests.id });
  if (!r) throw new Error("no request");
  return r.id;
}

/** The shop's first receipt (number 1), so the counter row exists to be held. */
async function firstReceipt(w: World): Promise<void> {
  const requestId = await pendingRequest(w);
  const done = await transaction(w.staff, (tx) =>
    approveRequest(w.staff, { requestId, amountPence: 500 }, tx),
  );
  if (done.outcome !== "approved" || done.receiptNumber !== 1) throw new Error("no first receipt");
}

/** A second connection holds `lockSql`'s rows FOR UPDATE in an open transaction until released. */
async function hold(lockSql: ReturnType<typeof sql>): Promise<() => Promise<void>> {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const done = db().transaction(async (tx) => {
    await tx.execute(lockSql);
    locked();
    await released;
  });
  await Promise.race([isLocked, done]);
  return async () => {
    release();
    await done;
  };
}
const holdCounter = (shopId: string) =>
  hold(sql`SELECT 1 FROM shop_receipt_counters WHERE shop_id = ${shopId} FOR UPDATE`);

const counter = async (shopId: string): Promise<number | undefined> =>
  (
    await db()
      .select({ n: shopReceiptCounters.lastNumber })
      .from(shopReceiptCounters)
      .where(eq(shopReceiptCounters.shopId, shopId))
  )[0]?.n;

/** Everything an approval writes for `requestId`: none of it may exist after a busy answer. */
async function written(w: World, requestId: string) {
  const [request] = await db().select().from(pointRequests).where(eq(pointRequests.id, requestId));
  const ledger = await db()
    .select({ id: ledgerEntries.id })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.requestId, requestId));
  const receipt = await db()
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.requestId, requestId));
  const audit = await db()
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(eq(auditLogs.entityId, requestId));
  const notices = await db()
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, w.customer.id),
        sql`${notifications.payload}->>'requestId' = ${requestId}`,
      ),
    );
  const outboxRows = await db().execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM outbox WHERE payload::text LIKE ${`%${requestId}%`}`,
  );
  return {
    status: request?.status,
    ledger: ledger.length,
    receipts: receipt.length,
    audit: audit.length,
    notices: notices.length,
    outbox: outboxRows[0]?.n ?? -1,
  };
}
const NOTHING = { ledger: 0, receipts: 0, audit: 0, notices: 0, outbox: 0 };

/** Every connection of the app pool at once (each sleeps, so none is reused): their lock_timeout. */
async function poolLockTimeouts(): Promise<{ values: string[]; connections: number }> {
  const max = DB_POOL_MAX.test.app ?? 1;
  const rows = await Promise.all(
    Array.from({ length: max }, () =>
      dbAs("app").execute<{ lt: string; pid: number }>(
        sql`SELECT current_setting('lock_timeout') AS lt, pg_backend_pid() AS pid, pg_sleep(0.3)::text AS s`,
      ),
    ),
  );
  const flat = rows.map((r) => r[0]);
  return {
    values: [...new Set(flat.map((r) => r?.lt ?? "?"))],
    connections: new Set(flat.map((r) => r?.pid)).size,
  };
}

async function timed<T>(run: () => Promise<T>): Promise<{ res: T; ms: number }> {
  const start = Date.now();
  const res = await run();
  return { res, ms: Date.now() - start };
}

describe("[P2-16] C-209: a decision queued on a busy shop answers busy, never INTERNAL", () => {
  it(
    "[P2-16] C-209: approve while another approval holds the counter → busy in ~3 s, nothing recorded; the retry takes the next number",
    async () => {
      const w = await world();
      await firstReceipt(w);
      const requestId = await pendingRequest(w);
      const input = { shopId: w.shop.id, requestId, amountPence: 450 };

      const release = await holdCounter(w.shop.id);
      let busy;
      try {
        busy = await timed(() =>
          runAsPrincipal(w.principals.staff, () => approveRequestAction(input)),
        );
      } finally {
        await release();
      }
      expect(busy.res).toEqual({ ok: false, error: { code: "UNAVAILABLE", message: SHOP_BUSY } });
      // The 3 s lock cap answers before the 5 s statement timeout would.
      expect(busy.ms).toBeGreaterThanOrEqual(2_900);
      expect(busy.ms).toBeLessThan(4_900);
      expect(await written(w, requestId)).toEqual({ status: "pending", ...NOTHING });
      expect(await counter(w.shop.id)).toBe(1);

      const retry = await runAsPrincipal(w.principals.staff, () => approveRequestAction(input));
      if (!retry.ok || retry.data.outcome !== "approved") throw new Error(JSON.stringify(retry));
      expect(retry.data.receiptNumber).toBe(2);
      expect(await counter(w.shop.id)).toBe(2);
      expect((await written(w, requestId)).status).toBe("approved");
    },
    SLOW,
  );

  it(
    "[P2-16] C-209: the owner's approval of a routed award under the same contention → busy, still awaiting the owner; the retry approves",
    async () => {
      const w = await world();
      await firstReceipt(w);
      const requestId = await pendingRequest(w);
      // £25 = 250 gold > the staff member's 200: routed to the owner (no counter taken).
      const routed = await runAsPrincipal(w.principals.staff, () =>
        approveRequestAction({ shopId: w.shop.id, requestId, amountPence: 2_500 }),
      );
      expect(routed).toMatchObject({ ok: true, data: { outcome: "awaiting_owner" } });
      const input = { shopId: w.shop.id, requestId, amountPence: 2_400 };

      const release = await holdCounter(w.shop.id);
      let busy;
      try {
        busy = await runAsPrincipal(w.principals.owner, () => ownerApproveAction(input));
      } finally {
        await release();
      }
      expect(busy).toEqual({ ok: false, error: { code: "UNAVAILABLE", message: SHOP_BUSY } });
      expect(await written(w, requestId)).toMatchObject({
        status: "awaiting_owner",
        ledger: 0,
        receipts: 0,
      });
      expect(await counter(w.shop.id)).toBe(1);

      const retry = await runAsPrincipal(w.principals.owner, () => ownerApproveAction(input));
      if (!retry.ok || retry.data.outcome !== "approved") throw new Error(JSON.stringify(retry));
      expect(retry.data.receiptNumber).toBe(2);
    },
    SLOW,
  );

  it(
    "[P2-16] C-209: a scan award under the same contention → busy, no request kept; the retry with the same key approves once",
    async () => {
      const w = await world();
      await firstReceipt(w);
      const card = await makeCustomerProfile(w.member.userId);
      const idempotencyKey = newId();
      const input = {
        shopId: w.shop.id,
        member: { memberId: card.memberId },
        idempotencyKey,
        amountPence: 450,
      };
      const byKey = () =>
        db()
          .select({ id: pointRequests.id, status: pointRequests.status })
          .from(pointRequests)
          .where(eq(pointRequests.idempotencyKey, idempotencyKey));

      const release = await holdCounter(w.shop.id);
      let busy;
      try {
        busy = await runAsPrincipal(w.principals.staff, () => scanAwardAction(input));
      } finally {
        await release();
      }
      expect(busy).toEqual({ ok: false, error: { code: "UNAVAILABLE", message: SHOP_BUSY } });
      expect(await byKey()).toEqual([]);
      expect(await counter(w.shop.id)).toBe(1);

      const retry = await runAsPrincipal(w.principals.staff, () => scanAwardAction(input));
      if (!retry.ok || retry.data.outcome !== "approved") throw new Error(JSON.stringify(retry));
      expect(retry.data.receiptNumber).toBe(2);
      expect(await byKey()).toEqual([{ id: retry.data.requestId, status: "approved" }]);
    },
    SLOW,
  );

  it(
    "[P2-16] C-209: a reject whose request row stays locked past the 5 s statement timeout → busy with the default copy, still pending",
    async () => {
      const w = await world();
      const requestId = await pendingRequest(w);
      const release = await hold(
        sql`SELECT 1 FROM point_requests WHERE id = ${requestId} FOR UPDATE`,
      );
      let busy;
      try {
        busy = await runAsPrincipal(w.principals.staff, () =>
          rejectRequestAction({ shopId: w.shop.id, requestId, reason: "no_purchase" }),
        );
      } finally {
        await release();
      }
      expect(busy).toEqual({
        ok: false,
        error: { code: "UNAVAILABLE", message: ERROR_MESSAGES.UNAVAILABLE },
      });
      expect((await written(w, requestId)).status).toBe("pending");
    },
    SLOW,
  );

  it(
    "[P5-11] C-209: a reversal whose membership row stays locked past the 5 s statement timeout → busy with the default copy, nothing reversed; the retry reverses once",
    async () => {
      const w = await world();
      const requestId = await pendingRequest(w);
      const award = await runAsPrincipal(w.principals.staff, () =>
        approveRequestAction({ shopId: w.shop.id, requestId, amountPence: 450 }),
      );
      if (!award.ok || award.data.outcome !== "approved") throw new Error(JSON.stringify(award));
      const [receipt] = await db()
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.requestId, requestId));
      if (!receipt) throw new Error("no receipt");
      const input = { shopId: w.shop.id, receiptId: receipt.id, reason: "mistake" as const };
      const state = async () => ({
        reversals: (
          await db()
            .select({ points: ledgerEntries.points })
            .from(ledgerEntries)
            .where(and(eq(ledgerEntries.receiptId, receipt.id), eq(ledgerEntries.type, "reversal")))
        ).map((r) => r.points),
        balance: (
          await db()
            .select({ n: memberships.progressGold })
            .from(memberships)
            .where(eq(memberships.id, w.member.id))
        )[0]?.n,
        written: await written(w, requestId),
      });
      const before = await state();
      expect(before).toMatchObject({ reversals: [], balance: 45 });

      const release = await hold(
        sql`SELECT 1 FROM memberships WHERE id = ${w.member.id} FOR UPDATE`,
      );
      let busy;
      try {
        busy = await runAsPrincipal(w.principals.owner, () => reverseAwardAction(input));
      } finally {
        await release();
      }
      expect(busy).toEqual({
        ok: false,
        error: { code: "UNAVAILABLE", message: ERROR_MESSAGES.UNAVAILABLE },
      });
      expect(await state()).toEqual(before);

      const retry = await runAsPrincipal(w.principals.owner, () => reverseAwardAction(input));
      expect(retry.ok, JSON.stringify(retry)).toBe(true);
      expect(await state()).toMatchObject({ reversals: [-45], balance: 0 });
    },
    SLOW,
  );

  it(
    "[P2-16] C-209: the 3 s lock cap never leaks: lock_timeout is 0 on every pooled connection after a commit and after a busy rollback",
    async () => {
      const w = await world();
      await firstReceipt(w);
      const afterCommit = await poolLockTimeouts();
      expect(afterCommit.values).toEqual(["0"]);
      expect(afterCommit.connections).toBe(DB_POOL_MAX.test.app);

      const requestId = await pendingRequest(w);
      const release = await holdCounter(w.shop.id);
      let busy;
      try {
        busy = await runAsPrincipal(w.principals.staff, () =>
          approveRequestAction({ shopId: w.shop.id, requestId, amountPence: 450 }),
        );
      } finally {
        await release();
      }
      expect(busy).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
      const afterRollback = await poolLockTimeouts();
      expect(afterRollback.values).toEqual(["0"]);
      expect(afterRollback.connections).toBe(DB_POOL_MAX.test.app);
    },
    SLOW,
  );
});
