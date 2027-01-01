import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { normaliseShopCode } from "@/lib/codes";
import { newId } from "@/lib/id";
import type { SocialNetwork } from "@/lib/social-links";
import { londonDate, shopDate } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { type AdminScope, mintAdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  adminMembers,
  auditLogs,
  notifications,
  outbox,
  payments,
  plans,
  pointRequests,
  receipts,
  rewards,
  shops,
  shopSuspensions,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import type { StorageProvider } from "@/server/integrations/storage";
import { sendShopClosingNotices } from "@/server/notifications/shop-closing";
import { transaction, withScope } from "@/server/repos/_base";
import type { AdminShopFilters } from "@/server/repos/admin-shops";
import {
  closeShop,
  listAdminShopsPage,
  readAdminShopDetail,
  removeShopSocialLink,
  restoreShop,
  suspendShop,
} from "@/server/services/admin-shops";
import { hashIp } from "@/server/services/audit";
import { expirePointRequests, REQUEST_TTL_MS } from "@/server/services/point-request-jobs";
import { removeShopFiles, runShopsArchive, shopFilePrefixes } from "@/server/services/shop-archive";
import { landingCacheKey } from "@/server/services/shop-landing";
import { saveSocialLinks } from "@/server/services/shop-settings";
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
 * P2-12 step B (PRODUCT §15–16; plan docs/phases/P2-12-plan.md §2; drizzle/0059): suspend, restore and close with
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
const SYSTEM = systemScope("test: the closing job");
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

  it("restores (no plan: active; dated states in admin-shops-plan.test.ts), ends the suspension and tells the owners", async () => {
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

describe("[P5-14] an admin removes one of a shop's social links", () => {
  const LINKS = {
    instagram: "https://www.instagram.com/brewandbloom",
    website: "https://not-the-cafe.example/",
  };
  const remove = (
    scope: AdminScope,
    over: Partial<{ network: SocialNetwork; link: string; reason: string }> = {},
  ) =>
    removeShopSocialLink(scope, {
      shopId: w.shop.id,
      network: "website",
      link: LINKS.website,
      reason: REASON,
      ip: IP,
      ...over,
    });
  const setShop = (v: Partial<typeof shops.$inferInsert>, id: string = w.shop.id) =>
    db()
      .update(shops)
      .set(v)
      .where(eq(shops.id, id as never));
  beforeEach(async () => {
    await setShop({ socialLinks: LINKS });
  });

  it("takes that link only, on that shop only; the audit row has the network and the reason, never the link", async () => {
    const other = await makeShop({ status: "active" });
    await setShop({ socialLinks: LINKS }, other.id);
    const key = cacheKey(landingCacheKey(w.shop.shopCode));
    await cacheRedis().set(key, "stale", "EX", 60);

    await expect(remove(w.support, { reason: `  ${REASON}  ` })).resolves.toEqual({
      removed: "website",
    });
    expect((await shopRow()).socialLinks).toEqual({ instagram: LINKS.instagram });
    expect((await shopRow(other.id)).socialLinks).toEqual(LINKS);
    const rows = await auditsFor("shop.social_link_removed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity: "shop",
      actorRole: "admin:support",
      ipHash: hashIp(IP),
    });
    expect(rows[0]?.meta).toEqual({ network: "website", reason: REASON });
    // The shop's public page shows it gone at once.
    expect(await cacheRedis().get(key)).toBeNull();
    expect((await readAdminShopDetail(w.owner, w.shop.id)).profile.socialLinks).toEqual({
      instagram: LINKS.instagram,
    });
  });

  it("a link that isn't there any more (a second admin, the owner) is a CONFLICT and writes nothing", async () => {
    const results = await Promise.allSettled([remove(w.owner), remove(w.support)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await appError(() => remove(w.owner))).code).toBe("CONFLICT");
    expect((await appError(() => remove(w.owner, { network: "x" }))).code).toBe("CONFLICT");
    expect(await auditsFor("shop.social_link_removed")).toHaveLength(1);
    expect((await shopRow()).socialLinks).toEqual({ instagram: LINKS.instagram });
  });

  it("[P5-14] a link the owner changed while the dialog was open stays: CONFLICT, nothing written", async () => {
    const fixed = { ...LINKS, website: "https://the-cafe.example/" };
    await setShop({ socialLinks: fixed });
    expect((await appError(() => remove(w.owner))).code).toBe("CONFLICT");
    expect((await shopRow()).socialLinks).toEqual(fixed);
    expect(await auditsFor("shop.social_link_removed")).toHaveLength(0);
  });

  it("refuses a short or long reason, an unknown shop, an archived shop and the roles without the action", async () => {
    for (const reason of ["Too short", " ".repeat(20), "x".repeat(501)]) {
      const err = await appError(() => remove(w.owner, { reason }));
      expect(err.code).toBe("VALIDATION");
      expect(err.fieldErrors?.["reason"]).toHaveLength(1);
    }
    const unknown = {
      shopId: newId(),
      network: "website",
      link: LINKS.website,
      reason: REASON,
      ip: IP,
    } as const;
    expect((await appError(() => removeShopSocialLink(w.owner, unknown))).code).toBe("NOT_FOUND");
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect((await appError(() => remove(scope))).code).toBe("FORBIDDEN");
    }
    await closeAs(w.owner);
    await setShop({ closedAt: new Date(Date.now() - 31 * DAY) });
    const empty = { private: memoryBucket().bucket, public: memoryBucket().bucket };
    expect((await runShopsArchive(SWEEP, new Date(), empty)).archived).toBe(1);
    expect((await appError(() => remove(w.owner))).code).toBe("CONFLICT");
    expect((await shopRow()).socialLinks).toEqual(LINKS);
    expect(await auditsFor("shop.social_link_removed")).toHaveLength(0);
  });

  it("the shop's owner can add a link again", async () => {
    await remove(w.owner);
    const owner = mintShopScope({ userId: w.ownerUserId, shopId: w.shop.id, role: "owner" });
    await saveSocialLinks(owner, { links: LINKS, ip: IP });
    expect((await shopRow()).socialLinks).toEqual(LINKS);
  });

  it("the admin page reads only well-formed links on the network's own host", async () => {
    await setShop({ socialLinks: { ...LINKS, facebook: "https://evil.example/brew" } });
    expect((await readAdminShopDetail(w.support, w.shop.id)).profile.socialLinks).toEqual(LINKS);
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

  it("an admin can't move a shop between plan states: that is the worker's (review SR-M1)", async () => {
    await db()
      .update(shops)
      .set({ status: "restricted" })
      .where(eq(shops.id, w.shop.id as never));
    for (const scope of [w.owner, w.support]) {
      expect(await pgCode(() => setStatus(scope, "active"))).toBe(DENIED);
    }
    expect((await shopRow()).status).toBe("restricted");
  });

  it("the shop's owner reads its suspensions with the admin's reason; its other staff don't (review SR-L3)", async () => {
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    await restoreShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    const staffUser = await makeUser();
    await makeStaff(w.shop.id, staffUser.id, "staff");
    const read = (scope: ReturnType<typeof mintShopScope>) =>
      transaction(scope, (tx) =>
        withScope(
          scope,
          (q) => q.select().from(shopSuspensions).where(eq(shopSuspensions.shopId, w.shop.id)),
          tx,
        ),
      );
    const owner = mintShopScope({ userId: w.ownerUserId, shopId: w.shop.id, role: "owner" });
    const staff = mintShopScope({ userId: staffUser.id, shopId: w.shop.id, role: "staff" });
    expect(await read(owner)).toHaveLength(1);
    expect(await read(staff)).toHaveLength(0);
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

describe("[P5-14] notices of a shop outside the UK carry the shop's own date", () => {
  // 21:30 UTC is 00:30 the next day in Riyadh, and still the same evening in London.
  const evening = new Date("2026-11-28T21:30:00Z");
  const country = (code: "GB" | "SA") =>
    db()
      .update(shops)
      .set({ country: code })
      .where(eq(shops.id, w.shop.id as never));

  it.each([
    ["SA", "2026-11-29"],
    ["GB", "2026-11-28"],
  ] as const)("suspended and restored in %s: %s", async (code, day) => {
    await country(code);
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP }, evening);
    await restoreShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP }, evening);
    const got = await noticesFor("shop_status_changed", w.ownerUserId);
    expect(got.map((n) => (n.payload as { effectiveOn: string }).effectiveOn)).toEqual([day, day]);
  });

  it("closed: the owner's and the members' last redeem day", async () => {
    await country("SA");
    await closeAs(w.owner);
    const closedAt = (await shopRow()).closedAt;
    if (!closedAt) throw new Error("not closed");
    const until = shopDate(new Date(closedAt.getTime() + 30 * DAY), "SA");
    const [owner] = await noticesFor("shop_status_changed", w.ownerUserId);
    expect(owner?.payload).toMatchObject({
      effectiveOn: shopDate(closedAt, "SA"),
      redeemUntil: until,
    });
    await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM);
    const [member] = await noticesFor("shop_closing", w.customer.id);
    expect(member?.payload).toMatchObject({ redeemUntil: until });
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
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM)).toEqual({
      sent: 1,
    });
    await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM);
    const got = await noticesFor("shop_closing", w.customer.id);
    expect(got).toHaveLength(1);
    expect(got[0]?.payload).toMatchObject({ shopId: w.shop.id });
    expect(await noticesFor("shop_closing", left.userId)).toHaveLength(0);
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.support, SYSTEM)).toEqual({
      skipped: "not-admin",
    });
  });

  it.each(["demoted", "removed"] as const)(
    "[P5-14] members are told even when the closing admin was %s before the job ran",
    async (how) => {
      await makeAdmin((await makeUser()).id, "owner"); // one owner has to stay
      await closeAs(w.owner);
      const mine = eq(adminMembers.userId, w.owner.userId);
      if (how === "demoted") await db().update(adminMembers).set({ role: "support" }).where(mine);
      else await db().delete(adminMembers).where(mine);
      expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM)).toEqual({
        sent: 1,
      });
      expect(await noticesFor("shop_closing", w.customer.id)).toHaveLength(1);
    },
  );

  it("[P5-14] a run after the last redeem day sends nothing", async () => {
    await closeAs(w.owner);
    vi.useFakeTimers({ now: Date.now() + 400 * 24 * 60 * 60_000, toFake: ["Date"] });
    try {
      expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM)).toEqual({
        skipped: "too-late",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("an admin can't send a closing notice for a shop that isn't closed, or any other notice type", async () => {
    expect(await sendShopClosingNotices({ shopId: w.shop.id }, w.owner, SYSTEM)).toEqual({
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

  it("only an admin owner writes the members' closing notice, as only an owner closes (review SR-L4)", async () => {
    await closeAs(w.owner);
    const notice = (scope: AdminScope) =>
      transaction(scope, (tx) =>
        withScope(
          scope,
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
    expect(await pgCode(() => notice(w.support))).toBe(DENIED);
    expect(await pgCode(() => notice(w.owner))).toBeUndefined();
  });
});

describe("[P2-12] customer requests open at a closure or suspension (P2-C close M3)", () => {
  const JOBS = systemScope("test: points-request expiry");

  /** An open request from the world's member, sent a minute ago (written as the table owner). */
  async function openRequest(status: "pending" | "awaiting_owner" = "pending") {
    const requestedAt = new Date(Date.now() - 60_000);
    const [row] = await db()
      .insert(pointRequests)
      .values({
        membershipId: w.member.id,
        userId: w.customer.id,
        shopId: w.shop.id,
        idempotencyKey: newId(),
        requestedAt,
        status,
        ...(status === "awaiting_owner" ? { amountPence: 1250, awardGold: 13 } : {}),
      })
      .returning({ id: pointRequests.id });
    if (!row) throw new Error("no request");
    return { id: row.id, requestedAt };
  }
  const requestRow = async (id: string) =>
    (await db().select().from(pointRequests).where(eq(pointRequests.id, id)))[0];

  async function expiresAsNormal(req: { id: string; requestedAt: Date }) {
    // Still open just before its 24 h; expired at 24 h, with the customer's one notice.
    await expirePointRequests(JOBS, new Date(req.requestedAt.getTime() + REQUEST_TTL_MS - 1_000));
    expect((await requestRow(req.id))?.status).not.toBe("expired");
    await expirePointRequests(JOBS, new Date(req.requestedAt.getTime() + REQUEST_TTL_MS));
    expect(await requestRow(req.id)).toMatchObject({ status: "expired" });
    const notices = (await noticesFor("request_expired", w.customer.id)).filter(
      (n) => (n.payload as { requestId?: string }).requestId === req.id,
    );
    expect(notices).toHaveLength(1);
  }

  it("a closure leaves them open, and they expire as normal at 24 h", async () => {
    const pending = await openRequest();
    await closeAs(w.owner);
    expect((await shopRow()).status).toBe("closed");
    expect((await requestRow(pending.id))?.status).toBe("pending");
    await expiresAsNormal(pending);
  });

  it("a suspension leaves them open, and they expire as normal at 24 h (PRODUCT §15)", async () => {
    const waiting = await openRequest("awaiting_owner");
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });
    expect((await shopRow()).status).toBe("suspended");
    expect((await requestRow(waiting.id))?.status).toBe("awaiting_owner");
    await expiresAsNormal(waiting);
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
      ...p.private.filter((x) => !x.startsWith("exports/")).map((x) => `${x}a.pdf`),
      // [P2-13 L8] a staff CSV export whose row a cascade removed: the archive takes it too.
      `exports/${w.shop.id}/e.csv`,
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
    expect(out).toMatchObject({ archived: 1, failed: 0, receipts: 1, files: 6 });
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

describe("[P2-12] the shops list and a shop's page (step D, plan §4)", () => {
  const NO_FILTERS: AdminShopFilters = {
    status: null,
    plan: null,
    region: null,
    category: null,
    namePattern: null,
    code: null,
  };
  const readsBy = (userId: string) =>
    db()
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "admin.read"), eq(auditLogs.actorId, userId)));

  it("lists by name in keyset pages and filters by status, postcode area, category and name or code", async () => {
    // A category of this test's own keeps other tests' shops out of the counts.
    const category = `cat-${crypto.randomUUID()}`;
    const made = await Promise.all(
      ["Cobble Bakery", "Amber Barbers", "Bright Nails", "Dune Deli"].map((name, i) =>
        makeShop({
          name,
          category,
          status: i === 2 ? "suspended" : "active",
          postcode: i % 2 === 0 ? "M4 1HN" : "SW1A 1AA",
        }),
      ),
    );
    const base = { ...NO_FILTERS, category };
    const all = await listAdminShopsPage(w.support, { filters: base, after: null });
    expect(all.items.map((s) => s.name)).toEqual([
      "Amber Barbers",
      "Bright Nails",
      "Cobble Bakery",
      "Dune Deli",
    ]);
    expect(all.next).toBeNull();
    expect(all.categories).toContain(category);

    const page = (filters: Partial<typeof base>) =>
      listAdminShopsPage(w.support, { filters: { ...base, ...filters }, after: null }).then((p) =>
        p.items.map((s) => s.name),
      );
    expect(await page({ status: "suspended" })).toEqual(["Bright Nails"]);
    expect(await page({ region: "M" })).toEqual(["Bright Nails", "Cobble Bakery"]);
    expect(await page({ region: "SW" })).toEqual(["Amber Barbers", "Dune Deli"]);
    expect(await page({ namePattern: "%deli%" })).toEqual(["Dune Deli"]);
    const code = normaliseShopCode(made[0]?.shopCode ?? "");
    expect(await page({ namePattern: `%${code ?? ""}%`, code })).toEqual(["Cobble Bakery"]);
    expect(await page({ status: "closed" })).toEqual([]);

    // Keyset: after Bright Nails come the two names after it, by name then id.
    const next = await listAdminShopsPage(w.support, {
      filters: base,
      after: { name: "Bright Nails", id: made[2]?.id ?? "" },
    });
    expect(next.items.map((s) => s.name)).toEqual(["Cobble Bakery", "Dune Deli"]);
  });

  it("the plan filter is the admin owner's: support's is dropped, never an error", async () => {
    const category = `cat-${crypto.randomUUID()}`;
    const [monthly, lifetime] = await Promise.all([
      makeShop({ name: "Monthly Mill", category, status: "active" }),
      makeShop({ name: "Lifetime Loft", category, status: "active" }),
    ]);
    await db()
      .insert(plans)
      .values([
        { shopId: monthly.id, type: "monthly", startsOn: "2026-11-01", expiresOn: "2026-12-01" },
        { shopId: lifetime.id, type: "lifetime", startsOn: "2026-11-01", expiresOn: null },
      ]);
    const filters = { ...NO_FILTERS, category, plan: "lifetime" as const };
    const owner = await listAdminShopsPage(w.owner, { filters, after: null });
    expect(owner.items.map((s) => s.name)).toEqual(["Lifetime Loft"]);
    const support = await listAdminShopsPage(w.support, { filters, after: null });
    expect(support.items.map((s) => s.name)).toEqual(["Lifetime Loft", "Monthly Mill"]);
  });

  it("the shop page: profile, team with 2FA, 30-day KPIs, suspensions; plan and payments for the owner only", async () => {
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, w.ownerUserId));
    await db().insert(plans).values({
      shopId: w.shop.id,
      type: "monthly",
      startsOn: "2026-11-01",
      expiresOn: "2026-12-01",
    });
    await db().insert(payments).values({
      shopId: w.shop.id,
      kind: "activation",
      amountPence: 2_900,
      method: "card",
      paidOn: "2026-11-01",
      periodStart: "2026-11-01",
      periodEnd: "2026-12-01",
      recordedBy: w.owner.userId,
    });
    await suspendShop(w.support, { shopId: w.shop.id, reason: REASON, ip: IP });

    const owner = await readAdminShopDetail(w.owner, w.shop.id);
    expect(owner.profile).toMatchObject({
      id: w.shop.id,
      shopCode: w.shop.shopCode,
      status: "suspended",
    });
    expect(owner.staff).toEqual([
      { userId: w.ownerUserId, name: "Test User", role: "owner", active: true, twoFactor: true },
    ]);
    expect(owner.kpis).toMatchObject({ members: 1, visits: 1, redeemed: 0 });
    expect(owner.kpis.gold).toBeGreaterThan(0);
    expect(owner.suspensions).toHaveLength(1);
    expect(owner.suspensions[0]).toMatchObject({ reason: REASON, restoredAt: null });
    expect(owner.billing?.plan).toEqual({
      type: "monthly",
      startsOn: "2026-11-01",
      expiresOn: "2026-12-01",
    });
    expect(owner.billing?.payments.map((p) => p.amountPence)).toEqual([2_900]);

    // Support reads the same page without the money (RLS keeps plans and payments from them too).
    const support = await readAdminShopDetail(w.support, w.shop.id);
    expect(support.billing).toBeNull();
    expect(support.kpis).toEqual(owner.kpis);
  });

  it("KPIs count only the last 30 days and only this shop", async () => {
    const other = await world();
    await approvedVisit(other.member);
    const page = await readAdminShopDetail(w.owner, w.shop.id, new Date(Date.now() + 31 * DAY));
    expect(page.kpis).toMatchObject({ members: 1, visits: 0, gold: 0, redeemed: 0 });
  });

  it("an unknown shop is NOT_FOUND; moderator and finance are refused; each view writes one admin.read row", async () => {
    expect((await appError(() => readAdminShopDetail(w.owner, crypto.randomUUID()))).code).toBe(
      "NOT_FOUND",
    );
    for (const role of ["moderator", "finance"] as const) {
      const scope = await admin(role);
      expect((await appError(() => readAdminShopDetail(scope, w.shop.id))).code).toBe("FORBIDDEN");
      expect(
        (await appError(() => listAdminShopsPage(scope, { filters: NO_FILTERS, after: null })))
          .code,
      ).toBe("FORBIDDEN");
      expect(await readsBy(scope.userId)).toHaveLength(0);
    }
    await readAdminShopDetail(w.support, w.shop.id);
    await listAdminShopsPage(w.support, { filters: NO_FILTERS, after: null });
    const rows = await readsBy(w.support.userId);
    expect(rows.map((r) => [r.entity, r.entityId, (r.meta as { reason: string }).reason])).toEqual(
      expect.arrayContaining([
        ["shop", w.shop.id, "shops.detail"],
        ["shop", null, "shops.list"],
      ]),
    );
    expect(rows).toHaveLength(2);
  });
});
