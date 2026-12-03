import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { londonDate } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { type AdminScope, mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  notifications,
  outbox,
  receipts,
  rewards,
  shops,
  shopSuspensions,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import type { StorageProvider } from "@/server/integrations/storage";
import { sendShopClosingNotices } from "@/server/notifications/shop-closing";
import { transaction, withScope } from "@/server/repos/_base";
import { closeShop, RESTORE_STATUS, restoreShop, suspendShop } from "@/server/services/admin-shops";
import { removeShopFiles, runShopsArchive, shopFilePrefixes } from "@/server/services/shop-archive";
import { landingCacheKey } from "@/server/services/shop-landing";
import {
  makeAdmin,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";

/**
 * P2-12 step B (PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2; drizzle/0057): suspend, restore and close with
 * their audit rows and owner notices, the database's status walls, the C-109 reward pause, the closure notices and
 * the archive job with C-99's storage-then-rows order.
 */
const DENIED = "42501";
const SWEEP = systemScope("test: the shops-archive sweep");
const DAY = 86_400_000;
const IP = "203.0.113.7";

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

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

async function world() {
  const [shop, ownerUser, customer, otherCustomer] = await Promise.all([
    makeShop({ status: "active", name: "Brew & Bloom Café" }),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeProgramme(shop.id, 1_000, { milestones: [], streak: null, rewardValidDays: 90 }),
  ]);
  const member = await makeMembership(customer.id, shop.id, { progressGold: 950 });
  const visit = await approvedVisit(member);
  const rewardId = visit.rewardIds[0];
  if (!rewardId) throw new Error("no reward unlocked");
  const [owner, support] = await Promise.all([admin("owner"), admin("support")]);
  return {
    shop,
    ownerUserId: ownerUser.id,
    member,
    rewardId,
    customer,
    otherCustomer,
    owner,
    support,
  };
}

type World = Awaited<ReturnType<typeof world>>;
let w: World;
beforeEach(async () => {
  w = await world();
});

const REASON = "Repeated complaints about refused redemptions.";
const shopRow = async (id: string = w.shop.id) => {
  const [row] = await db()
    .select()
    .from(shops)
    .where(eq(shops.id, id as never));
  if (!row) throw new Error("no shop");
  return row;
};
const rewardRow = async (id: string = w.rewardId) => {
  const [row] = await db().select().from(rewards).where(eq(rewards.id, id));
  if (!row) throw new Error("no reward");
  return row;
};
const auditsFor = (action: string, shopId: string = w.shop.id) =>
  db()
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, shopId)));
const noticesFor = (type: string, userId: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.type, type), eq(notifications.userId, userId)));
const jobs = (queue: string, jobName: string) =>
  db()
    .select()
    .from(outbox)
    .where(and(eq(outbox.queue, queue), eq(outbox.jobName, jobName)));

/** Moves a suspension's start back, as if the shop had been suspended `days` ago (table owner). */
async function backdateSuspension(days: number, shopId: string = w.shop.id): Promise<Date> {
  const [row] = await db()
    .update(shopSuspensions)
    .set({ suspendedAt: sql`now() - make_interval(days => ${days})` })
    .where(and(eq(shopSuspensions.shopId, shopId), sql`${shopSuspensions.restoredAt} IS NULL`))
    .returning({ at: shopSuspensions.suspendedAt });
  if (!row) throw new Error("no open suspension");
  return row.at;
}

async function closeAs(scope: AdminScope, over: { code?: string; grant?: boolean } = {}) {
  const sessionId = crypto.randomUUID();
  if (over.grant !== false) {
    await storeStepUpGrant({
      sessionId,
      userId: scope.userId,
      shopId: w.shop.id,
      purpose: "shop-close",
    });
  }
  return closeShop(scope, {
    shopId: w.shop.id,
    reason: REASON,
    confirmCode: over.code ?? w.shop.shopCode,
    ip: IP,
    sessionId,
  });
}

/** An in-memory bucket (the archive's storage seam). */
function memoryBucket(seed: string[] = [], failOn: string | null = null) {
  const keys = new Set(seed);
  const bucket: StorageProvider = {
    put: async (key) => void keys.add(key),
    get: async () => null,
    delete: async (key) => void keys.delete(key),
    deletePrefix: async (prefix) => {
      if (failOn && prefix.startsWith(failOn)) throw new Error("storage down");
      let n = 0;
      for (const k of [...keys]) if (k.startsWith(prefix)) n += Number(keys.delete(k));
      return n;
    },
    exists: async (key) => keys.has(key),
    list: async (prefix, max = 100) => [...keys].filter((k) => k.startsWith(prefix)).slice(0, max),
  };
  return { bucket, keys };
}

describe("[P2-12] suspend and restore", () => {
  it("suspends an active shop: the suspension, the audit row and the owners' notice + email commit together", async () => {
    await expect(
      suspendShop(w.support, { shopId: w.shop.id, reason: `  ${REASON}  `, ip: IP }),
    ).resolves.toEqual({
      status: "suspended",
    });
    expect((await shopRow()).status).toBe("suspended");
    const [open] = await db()
      .select()
      .from(shopSuspensions)
      .where(eq(shopSuspensions.shopId, w.shop.id));
    expect(open).toMatchObject({ reason: REASON, suspendedBy: w.support.userId, restoredAt: null });
    const [entry] = await auditsFor("shop.suspend");
    expect(entry?.meta).toEqual({ from: "active", to: "suspended", reason: REASON });
    expect(entry?.actorRole).toBe("admin:support");
    const [notice] = await noticesFor("shop_status_changed", w.ownerUserId);
    expect(notice?.payload).toMatchObject({
      shopId: w.shop.id,
      status: "suspended",
      redeemUntil: null,
    });
    const mails = await jobs("email", "notification");
    expect(
      mails.some(
        (m) =>
          (m.payload as { data: { notificationId: string } }).data.notificationId === notice?.id,
      ),
    ).toBe(true);
  });

  it("refuses a short reason, a pending, suspended or closed shop, and the roles without the action", async () => {
    const short = await appError(() =>
      suspendShop(w.owner, { shopId: w.shop.id, reason: " too short ", ip: IP }),
    );
    expect(short.code).toBe("VALIDATION");
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(
        (await appError(() => suspendShop(scope, { shopId: w.shop.id, reason: REASON, ip: IP })))
          .code,
      ).toBe("FORBIDDEN");
    }
    const pending = await makeShop({ status: "pending" });
    expect(
      (await appError(() => suspendShop(w.owner, { shopId: pending.id, reason: REASON, ip: IP })))
        .code,
    ).toBe("CONFLICT");
    await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    const again = await appError(() =>
      suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP }),
    );
    expect([again.code, again.message]).toEqual(["CONFLICT", "This shop is already suspended."]);
    expect(
      await db().select().from(shopSuspensions).where(eq(shopSuspensions.shopId, w.shop.id)),
    ).toHaveLength(1);
    const missing = await appError(() =>
      suspendShop(w.owner, { shopId: crypto.randomUUID(), reason: REASON, ip: IP }),
    );
    expect(missing.code).toBe("NOT_FOUND");
  });

  it(`restores to ${RESTORE_STATUS} (until C-144), ends the suspension and tells the owners`, async () => {
    expect(RESTORE_STATUS).toBe("active");
    await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    const out = await restoreShop(w.support, {
      shopId: w.shop.id,
      reason: "Complaints resolved with the owner.",
      ip: IP,
    });
    expect(out.status).toBe("active");
    expect((await shopRow()).status).toBe("active");
    const [row] = await db()
      .select()
      .from(shopSuspensions)
      .where(eq(shopSuspensions.shopId, w.shop.id));
    expect(row).toMatchObject({
      restoredBy: w.support.userId,
      restoreReason: "Complaints resolved with the owner.",
    });
    expect(row?.restoredAt).toBeInstanceOf(Date);
    const [entry] = await auditsFor("shop.restore");
    expect(entry?.meta).toMatchObject({ from: "suspended", to: "active", rewardsMoved: 1 });
    const notices = await noticesFor("shop_status_changed", w.ownerUserId);
    expect(notices.map((n) => (n.payload as { status: string }).status).sort()).toEqual([
      "restored",
      "suspended",
    ]);
  });

  it("each status change drops the shop's cached landing page at once (P1-02: no 60 s of a stale status)", async () => {
    const key = cacheKey(landingCacheKey(w.shop.shopCode));
    const cachedAfter = async (change: () => Promise<unknown>) => {
      await cacheRedis().set(key, "stale", "EX", 60);
      await change();
      return cacheRedis().get(key);
    };
    expect(
      await cachedAfter(() => suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP })),
    ).toBeNull();
    expect(
      await cachedAfter(() => restoreShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP })),
    ).toBeNull();
    expect(await cachedAfter(() => closeAs(w.owner))).toBeNull();
  });

  it("refuses to restore a shop that isn't suspended, or is closed", async () => {
    const active = await appError(() =>
      restoreShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP }),
    );
    expect([active.code, active.message]).toEqual(["CONFLICT", "This shop isn't suspended."]);
    await closeAs(w.owner);
    const closed = await appError(() =>
      restoreShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP }),
    );
    expect([closed.code, closed.message]).toEqual([
      "CONFLICT",
      "This shop is closed. A closed shop can't be restored.",
    ]);
  });
});

describe("[P2-12] C-109 reward pause", () => {
  it("suspend 10 days → restore → a valid reward's expiry moves on by 10 days; a lapsed or redeemed one doesn't", async () => {
    const before = await rewardRow();
    // A second reward that had already lapsed before the suspension, and a third already redeemed.
    const second = await makeMembership(w.otherCustomer.id, w.shop.id, { progressGold: 950 });
    const lapsed = await approvedVisit(second);
    const lapsedId = lapsed.rewardIds[0] ?? "";
    await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    const since = await backdateSuspension(10);
    await db()
      .update(rewards)
      .set({ expiresAt: new Date(since.getTime() - DAY) })
      .where(eq(rewards.id, lapsedId));
    const out = await restoreShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    expect(out.rewardsMoved).toBe(1);
    const after = await rewardRow();
    const shift = after.expiresAt.getTime() - before.expiresAt.getTime();
    expect(shift).toBeGreaterThanOrEqual(10 * DAY);
    expect(shift).toBeLessThan(10 * DAY + 60_000);
    expect((await rewardRow(lapsedId)).expiresAt.getTime()).toBe(since.getTime() - DAY);
  });

  it("two suspensions with a restore between add each pause once; a second restore call changes nothing", async () => {
    const start = (await rewardRow()).expiresAt.getTime();
    await suspendShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    await backdateSuspension(3);
    await restoreShop(w.owner, { shopId: w.shop.id, reason: REASON, ip: IP });
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    await backdateSuspension(4);
    await restoreShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    const shift = (await rewardRow()).expiresAt.getTime() - start;
    expect(shift).toBeGreaterThanOrEqual(7 * DAY);
    expect(shift).toBeLessThan(7 * DAY + 60_000);
    const again = await transaction(w.owner, (tx) =>
      withScope(
        w.owner,
        (q) =>
          q.execute<{ n: number }>(
            sql`SELECT public.restore_shop_rewards(${w.shop.id}::uuid, ${REASON}) AS n`,
          ),
        tx,
      ),
    );
    expect(Number(again[0]?.n)).toBe(-1);
    expect((await rewardRow()).expiresAt.getTime() - start).toBe(shift);
  });

  it("the web role can't move an expiry itself, and only an admin owner/support may call the restore", async () => {
    const staff = mintShopScope({ userId: w.ownerUserId, shopId: w.shop.id, role: "owner" });
    expect(
      await pgCode(() =>
        transaction(staff, (tx) =>
          withScope(
            staff,
            (q) =>
              q
                .update(rewards)
                .set({ expiresAt: new Date(Date.now() + 400 * DAY) })
                .where(eq(rewards.id, w.rewardId)),
            tx,
          ),
        ),
      ),
    ).toBe(DENIED);
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect(
        await pgCode(() =>
          transaction(scope, (tx) =>
            withScope(
              scope,
              (q) =>
                q.execute(sql`SELECT public.restore_shop_rewards(${w.shop.id}::uuid, ${REASON})`),
              tx,
            ),
          ),
        ),
      ).toBe(DENIED);
    }
  });
});

describe("[P2-12] the database's status walls (shops_status_guard)", () => {
  const setStatus = (
    scope: AdminScope,
    status: "active" | "suspended" | "closed",
    id: string = w.shop.id,
  ) =>
    transaction(scope, (tx) =>
      withScope(
        scope,
        (q) =>
          q
            .update(shops)
            .set({ status })
            .where(eq(shops.id, id as never)),
        tx,
      ),
    );

  it("support can't close; nothing leaves closed; suspended needs an open suspension", async () => {
    expect(await pgCode(() => setStatus(w.support, "closed"))).toBe(DENIED);
    expect(await pgCode(() => setStatus(w.owner, "suspended"))).toBe(DENIED);
    await closeAs(w.owner);
    for (const to of ["active", "suspended"] as const) {
      expect(await pgCode(() => setStatus(w.owner, to))).toBe(DENIED);
    }
  });

  it("an open suspension needs its shop suspended by commit", async () => {
    const code = await pgCode(() =>
      transaction(w.owner, (tx) =>
        withScope(
          w.owner,
          (q) =>
            q
              .insert(shopSuspensions)
              .values({ shopId: w.shop.id, suspendedBy: w.owner.userId, reason: REASON }),
          tx,
        ),
      ),
    );
    expect(code).toBe("23514");
  });

  it("archived_at is the worker's, once, 30 days after closing", async () => {
    await closeAs(w.owner);
    const stamp = () =>
      transaction(w.owner, (tx) =>
        withScope(
          w.owner,
          (q) =>
            q
              .update(shops)
              .set({ archivedAt: sql`now()` })
              .where(eq(shops.id, w.shop.id as never)),
          tx,
        ),
      );
    expect(await pgCode(stamp)).toBe(DENIED);
  });
});

describe("[P2-12] close", () => {
  it("closes with the code and a step-up: status, deadline, owner notice and the members' notice job", async () => {
    const out = await closeAs(w.owner, { code: ` ${w.shop.shopCode.toLowerCase()} ` });
    const row = await shopRow();
    expect(row.status).toBe("closed");
    expect(row.closedAt).toBeInstanceOf(Date);
    expect(out.redeemUntil.getTime()).toBe((row.closedAt?.getTime() ?? 0) + 30 * DAY);
    const [notice] = await noticesFor("shop_status_changed", w.ownerUserId);
    expect(notice?.payload).toMatchObject({
      status: "closed",
      redeemUntil: londonDate(out.redeemUntil),
    });
    const closing = await jobs("notifications", "shop-closing");
    expect(closing.map((j) => (j.payload as { data: unknown }).data)).toContainEqual({
      shopId: w.shop.id,
    });
    const [entry] = await auditsFor("shop.close");
    expect(entry?.meta).toMatchObject({ from: "active", to: "closed", reason: REASON });
  });

  it("refuses support, a wrong code, a missing step-up (nothing kept) and a closed shop", async () => {
    expect((await appError(() => closeAs(w.support))).code).toBe("FORBIDDEN");
    const wrong = await appError(() => closeAs(w.owner, { code: "ZZZZZZ" }));
    expect(wrong.code).toBe("VALIDATION");
    const noGrant = await appError(() => closeAs(w.owner, { grant: false }));
    expect(noGrant.code).toBe("MFA_REQUIRED");
    expect((await shopRow()).status).toBe("active");
    expect(await auditsFor("shop.close")).toHaveLength(0);
    expect(await noticesFor("shop_status_changed", w.ownerUserId)).toHaveLength(0);
    await closeAs(w.owner);
    const again = await appError(() => closeAs(w.owner));
    expect([again.code, again.message]).toEqual(["CONFLICT", "This shop is already closed."]);
  });

  it("closing a suspended shop ends the suspension and gives rewards the paused time first", async () => {
    const before = (await rewardRow()).expiresAt.getTime();
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    await backdateSuspension(5);
    const out = await closeAs(w.owner);
    expect(out.rewardsMoved).toBe(1);
    const [row] = await db()
      .select()
      .from(shopSuspensions)
      .where(eq(shopSuspensions.shopId, w.shop.id));
    expect(row?.restoredAt).toBeInstanceOf(Date);
    const shift = (await rewardRow()).expiresAt.getTime() - before;
    expect(shift).toBeGreaterThanOrEqual(5 * DAY);
    expect(shift).toBeLessThan(5 * DAY + 60_000);
  });

  it("the closing job tells each current member once (a re-run sends nothing twice); a left member gets none", async () => {
    const left = await makeMembership(w.otherCustomer.id, w.shop.id, { leftAt: new Date() });
    await closeAs(w.owner);
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner)).toEqual({ sent: 1 });
    await sendShopClosingNotices({ shopId: w.shop.id }, w.owner);
    const got = await noticesFor("shop_closing", w.customer.id);
    expect(got).toHaveLength(1);
    expect(got[0]?.payload).toMatchObject({ shopId: w.shop.id });
    expect(await noticesFor("shop_closing", left.userId)).toHaveLength(0);
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.support)).toEqual({
      skipped: "not-admin",
    });
  });

  it("an admin can't send a closing notice for a shop that isn't closed, or any other notice type", async () => {
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner)).toEqual({
      skipped: "not-closed",
    });
    const forged = () =>
      transaction(w.owner, (tx) =>
        withScope(
          w.owner,
          (q) =>
            q.insert(notifications).values({
              id: crypto.randomUUID(),
              userId: w.customer.id,
              shopId: w.shop.id,
              type: "shop_closing",
              category: "transactional",
              payload: {},
              createdAt: new Date(),
            }),
          tx,
        ),
      );
    expect(await pgCode(forged)).toBe(DENIED);
  });
});

describe("[P2-12] archive and C-99", () => {
  const closedDaysAgo = (days: number) =>
    db()
      .update(shops)
      .set({ closedAt: sql`now() - make_interval(days => ${days})` })
      .where(eq(shops.id, w.shop.id as never));

  function seededBuckets() {
    const p = shopFilePrefixes(w.shop.id);
    const priv = memoryBucket([
      ...p.private.map((x) => `${x}a.pdf`),
      `invoices/${w.shop.id}/x.pdf`,
      "receipts/other-shop/a.pdf",
    ]);
    const pub = memoryBucket(p.public.map((x) => `${x}logo/800.webp`));
    return { priv, pub, buckets: { private: priv.bucket, public: pub.bucket } };
  }

  it("archives a shop 30 days after closing: files, then receipt rows, then the stamp (invoices kept)", async () => {
    await closeAs(w.owner);
    await closedDaysAgo(29);
    const s = seededBuckets();
    expect((await runShopsArchive(SWEEP, new Date(), s.buckets)).archived).toBe(0);
    await closedDaysAgo(31);
    const out = await runShopsArchive(SWEEP, new Date(), s.buckets);
    expect(out).toMatchObject({ archived: 1, failed: 0, receipts: 1, files: 5 });
    expect([...s.priv.keys].sort()).toEqual(
      [`invoices/${w.shop.id}/x.pdf`, "receipts/other-shop/a.pdf"].sort(),
    );
    expect(s.pub.keys.size).toBe(0);
    expect(await db().select().from(receipts).where(eq(receipts.shopId, w.shop.id))).toHaveLength(
      0,
    );
    expect((await shopRow()).archivedAt).toBeInstanceOf(Date);
    expect(await auditsFor("shop.archive")).toHaveLength(1);
    expect((await runShopsArchive(SWEEP, new Date(), s.buckets)).archived).toBe(0);
  });

  it("a storage failure keeps the rows and leaves the shop due for the next run", async () => {
    await closeAs(w.owner);
    await closedDaysAgo(31);
    const broken = memoryBucket([`receipts/${w.shop.id}/a.pdf`], "receipt-photos/");
    const out = await runShopsArchive(SWEEP, new Date(), {
      private: broken.bucket,
      public: memoryBucket().bucket,
    });
    expect(out).toMatchObject({ archived: 0, failed: 1 });
    expect(await db().select().from(receipts).where(eq(receipts.shopId, w.shop.id))).toHaveLength(
      1,
    );
    expect((await shopRow()).archivedAt).toBeNull();
  });

  it("removeShopFiles throws when a file is still there after the delete (a racing write)", async () => {
    const sticky = memoryBucket([`kits/${w.shop.id}/poster.pdf`]);
    sticky.bucket.deletePrefix = async () => 0;
    await expect(
      removeShopFiles(w.shop.id, { private: sticky.bucket, public: memoryBucket().bucket }),
    ).rejects.toThrow(/files remain/);
  });

  it("the worker can't delete an open (or recently closed) shop's receipts", async () => {
    const del = () =>
      transaction(SWEEP, (tx) =>
        withScope(
          SWEEP,
          (q) => q.delete(receipts).where(eq(receipts.shopId, w.shop.id as never)),
          tx,
        ),
      );
    expect(await pgCode(del)).toBe(DENIED);
    await closeAs(w.owner);
    expect(await pgCode(del)).toBe(DENIED);
  });

  it("rewards redeem on day 30 after closing and not on day 31 (shop_redeemable)", async () => {
    await closeAs(w.owner);
    const redeemable = async () => {
      const [r] = await db().execute<{ ok: boolean }>(
        sql`SELECT public.shop_redeemable(${w.shop.id}::uuid) AS ok`,
      );
      return r?.ok;
    };
    await db()
      .update(shops)
      .set({ closedAt: sql`now() - interval '29 days 23 hours'` })
      .where(eq(shops.id, w.shop.id as never));
    expect(await redeemable()).toBe(true);
    await closedDaysAgo(31);
    expect(await redeemable()).toBe(false);
  });
});
