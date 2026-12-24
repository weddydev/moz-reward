import { createECDH, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  pushRestorable,
  restorePush,
  subscribePush,
  unsubscribePush,
} from "@/features/notifications/push-actions";
import { newId } from "@/lib/id";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintCustomerScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  marketingPushLedger,
  pushDeliveries,
  pushSubscriptions,
  sessions,
  shopStaff,
} from "@/server/db/schema";
import { transaction, withScope } from "@/server/repos/_base";
import { listOwnPushDevices } from "@/server/repos/push-subscriptions";
import { purgeBatch } from "@/server/repos/retention";
import type * as RateLimitModule from "@/server/security/rate-limit";
import {
  MAX_PUSH_SUBSCRIPTIONS,
  rebindPushToSession,
  subscribeToPush,
  unsubscribeFromPush,
} from "@/server/services/push-subscriptions";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import type * as NextHeaders from "next/headers";

/**
 * P3-07 step A: Web Push subscriptions (security design MUSTs 2, 6, 7, 8, 16). Subscribe, re-bind, move between
 * accounts only with the same browser's keys, the ≤ 10 limit under parallel subscribes, the session tie (sign-out,
 * revocation, expiry), the walls (RLS: own rows, own live session, worker-only tables), the fail-closed limits and the
 * retention rules.
 */
const faults = vi.hoisted(() => ({ redisDown: null as Redis | null }));
vi.mock("@/server/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof RateLimitModule>();
  return {
    ...actual,
    limitOrThrow: (opts: Parameters<typeof actual.limitOrThrow>[0]) =>
      actual.limitOrThrow(
        opts,
        faults.redisDown ? actual.createLimiter(faults.redisDown) : undefined,
      ),
  };
});
/** The browser's cookies, for the actions that write the push cookie (P5-02): outside a request there are none. */
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof NextHeaders>()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string, options: { maxAge: number }) => {
        if (options.maxAge === 0) jar.delete(name);
        else jar.set(name, value);
      },
    }),
}));
const down = new Redis("redis://127.0.0.1:1", {
  lazyConnect: true,
  maxRetriesPerRequest: 0,
  enableOfflineQueue: false,
  retryStrategy: () => null,
});
afterEach(() => {
  faults.redisDown = null;
  jar.clear();
});
afterAll(() => {
  down.disconnect();
});

const SYSTEM = systemScope("push subscription tests");

/** The database's own message (Drizzle wraps it as the cause). */
async function dbError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? cause.message : String(err);
  }
  return "no error";
}

const browserKeys = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
};
const endpoint = () =>
  `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`;
const sub = () => ({ endpoint: endpoint(), keys: browserKeys() });

async function session(userId: string, expiresInMs = 3_600_000): Promise<string> {
  const [row] = await db()
    .insert(sessions)
    .values({ userId, token: `push_${newId()}`, expiresAt: new Date(Date.now() + expiresInMs) })
    .returning({ id: sessions.id });
  if (!row) throw new Error("no session");
  return row.id;
}

async function account() {
  const user = await makeUser();
  const sessionId = await session(user.id);
  const principal = await loadPrincipal({
    userId: user.id,
    mfaVerified: true,
    sessionCreatedAt: new Date(),
    sessionId,
  });
  return { userId: user.id, sessionId, principal, scope: mintCustomerScope({ userId: user.id }) };
}

const rowsOf = (userId: string) =>
  db()
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .orderBy(pushSubscriptions.createdAt);

describe("[P3-07] subscribe, re-bind and unsubscribe (MUSTs 6–8)", () => {
  it("subscribing stores the device for the caller and the current session; re-binding moves it to the new session", async () => {
    const a = await account();
    const s = sub();
    const res = await runAsPrincipal(a.principal, () => subscribePush(s));
    expect(res).toEqual({ ok: true, data: { subscribed: true, dropped: 0 } });
    const [row] = await rowsOf(a.userId);
    expect(row).toMatchObject({ endpoint: s.endpoint, sessionId: a.sessionId, ...s.keys });

    // A later sign-in on the same browser re-binds the same endpoint (one row, the new session, fresh keys allowed).
    const later = await session(a.userId);
    const keys = browserKeys();
    await subscribeToPush(a.scope, later, { endpoint: s.endpoint, keys });
    const after = await rowsOf(a.userId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: row?.id, sessionId: later, ...keys });
    expect(after[0]?.lastUsedAt.getTime()).toBeGreaterThanOrEqual(row?.lastUsedAt.getTime() ?? 0);

    // The devices list shows the push service's host only.
    const devices = await listOwnPushDevices(a.scope);
    expect(devices.map((d) => ({ id: d.id, host: d.host, createdAt: d.createdAt }))).toEqual([
      { id: row?.id, host: "fcm.googleapis.com", createdAt: row?.createdAt },
    ]);
    expect(Object.keys(devices[0] ?? {}).sort()).toEqual(["createdAt", "host", "id", "lastUsedAt"]);

    // Turning push off removes this device; a second time (or another's endpoint) is a no-op.
    expect(
      await runAsPrincipal(a.principal, () => unsubscribePush({ endpoint: s.endpoint })),
    ).toEqual({
      ok: true,
      data: { removed: true },
    });
    expect(await rowsOf(a.userId)).toEqual([]);
    expect(await unsubscribeFromPush(a.scope, s.endpoint)).toEqual({ removed: false });
  });

  it("the same browser under another account moves to it; another browser's keys for that endpoint are refused (409)", async () => {
    const [a, b, c] = await Promise.all([account(), account(), account()]);
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    const [before] = await rowsOf(a.userId);

    // B in the same browser (same keys): the endpoint now belongs to B, as a new row.
    await subscribeToPush(b.scope, b.sessionId, s);
    expect(await rowsOf(a.userId)).toEqual([]);
    const [mine] = await rowsOf(b.userId);
    expect(mine).toMatchObject({ endpoint: s.endpoint, sessionId: b.sessionId });
    expect(mine?.id).not.toBe(before?.id);

    // C claims the endpoint with other keys (a forged or copied endpoint): refused, nothing changes.
    const res = await runAsPrincipal(c.principal, () =>
      subscribePush({ endpoint: s.endpoint, keys: browserKeys() }),
    );
    expect(res).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(await rowsOf(c.userId)).toEqual([]);
    expect((await rowsOf(b.userId)).map((r) => r.id)).toEqual([mine?.id]);
  });

  it("a load's re-bind only re-binds the caller's own row: another account's device never moves without a press (step C review #1)", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const s = sub();
    await runAsPrincipal(a.principal, () => subscribePush(s));
    const [aRow] = await rowsOf(a.userId);
    // A's session runs out without a sign-out; B signs in on the same browser and the page re-binds.
    await db()
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.id, a.sessionId));
    expect(await runAsPrincipal(b.principal, () => subscribePush({ ...s, rebind: true }))).toEqual({
      ok: true,
      data: { subscribed: false, dropped: 0 },
    });
    expect(await rowsOf(a.userId)).toEqual([aRow]);
    expect(await rowsOf(b.userId)).toEqual([]);
    // B pressing "Turn on" is what moves it (same browser keys, MUST 6).
    expect(await runAsPrincipal(b.principal, () => subscribePush(s))).toMatchObject({
      ok: true,
      data: { subscribed: true },
    });
    expect(await rowsOf(a.userId)).toEqual([]);
    expect(await rowsOf(b.userId)).toMatchObject([
      { endpoint: s.endpoint, sessionId: b.sessionId },
    ]);
  });

  it("a re-bind ties the caller's own row to the new session; with a new key it replaces that row, never anyone else's", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    const [first] = await rowsOf(a.userId);
    const later = await session(a.userId);
    expect(await rebindPushToSession(a.scope, later, { ...s, rebind: true })).toEqual({
      bound: true,
    });
    expect(await rowsOf(a.userId)).toMatchObject([{ id: first?.id, sessionId: later }]);
    // A re-bind of an endpoint nobody holds inserts nothing.
    expect(await rebindPushToSession(a.scope, later, { ...sub(), rebind: true })).toEqual({
      bound: false,
    });
    // The VAPID key changed: the browser's new subscription replaces A's old row (MUST 1; step C review #5).
    const fresh = sub();
    expect(
      await rebindPushToSession(a.scope, later, {
        ...fresh,
        rebind: true,
        previousEndpoint: s.endpoint,
      }),
    ).toEqual({ bound: true });
    expect((await rowsOf(a.userId)).map((r) => [r.endpoint, r.sessionId])).toEqual([
      [fresh.endpoint, later],
    ]);
    // B naming A's endpoint as its previous one changes nothing.
    const other = sub();
    expect(
      await rebindPushToSession(b.scope, b.sessionId, {
        ...other,
        rebind: true,
        previousEndpoint: fresh.endpoint,
      }),
    ).toEqual({ bound: false });
    expect((await rowsOf(a.userId)).map((r) => r.endpoint)).toEqual([fresh.endpoint]);
    expect(await rowsOf(b.userId)).toEqual([]);
  });

  it("[P3-07] a re-bind without a session binds nothing; a previous endpoint equal to the new one is a plain re-bind", async () => {
    const a = await account();
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    const [first] = await rowsOf(a.userId);
    // No session id (a signed-out render): nothing to tie the device to, nothing written.
    expect(await rebindPushToSession(a.scope, null, { ...s, rebind: true })).toEqual({
      bound: false,
    });
    expect(await rowsOf(a.userId)).toEqual([first]);
    // The browser reports the same endpoint as its previous one: the row is kept and only re-bound (fresh keys).
    const later = await session(a.userId);
    const keys = browserKeys();
    expect(
      await rebindPushToSession(a.scope, later, {
        endpoint: s.endpoint,
        keys,
        rebind: true,
        previousEndpoint: s.endpoint,
      }),
    ).toEqual({ bound: true });
    expect(await rowsOf(a.userId)).toMatchObject([{ id: first?.id, sessionId: later, ...keys }]);
  });

  it("[P3-07] a re-bind whose new endpoint another account holds is refused (409) and rolls back: the caller's old row stays", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const mine = sub();
    const theirs = sub();
    await subscribeToPush(a.scope, a.sessionId, mine);
    await subscribeToPush(b.scope, b.sessionId, theirs);
    const [aRow] = await rowsOf(a.userId);
    const [bRow] = await rowsOf(b.userId);
    await expect(
      rebindPushToSession(a.scope, a.sessionId, {
        endpoint: theirs.endpoint,
        keys: browserKeys(),
        rebind: true,
        previousEndpoint: mine.endpoint,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    // The delete of A's old row ran in the same transaction: the refusal leaves both rows exactly as they were.
    expect(await rowsOf(a.userId)).toEqual([aRow]);
    expect(await rowsOf(b.userId)).toEqual([bRow]);
  });

  it("[P3-07] a re-bind on an expired session is not mapped to a 409: the database's refusal propagates and nothing changes", async () => {
    const a = await account();
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    const [first] = await rowsOf(a.userId);
    const expired = await session(a.userId, -60_000);
    const err = await rebindPushToSession(a.scope, expired, { ...s, rebind: true }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(err).not.toMatchObject({ code: "CONFLICT" });
    expect(await rowsOf(a.userId)).toEqual([first]);
  });

  it(`${String(2 * MAX_PUSH_SUBSCRIPTIONS)} parallel subscribes leave the newest ${String(MAX_PUSH_SUBSCRIPTIONS)} (oldest dropped)`, async () => {
    const a = await account();
    const subs = Array.from({ length: 2 * MAX_PUSH_SUBSCRIPTIONS }, sub);
    const results = await Promise.all(subs.map((s) => subscribeToPush(a.scope, a.sessionId, s)));
    expect(results.reduce((n, r) => n + r.dropped, 0)).toBe(MAX_PUSH_SUBSCRIPTIONS);
    const rows = await rowsOf(a.userId);
    expect(rows).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    // The kept ones are the last ten the lock let through.
    const kept = new Set(rows.map((r) => r.id));
    const order = [...results].map((r) => r.subscriptionId);
    expect(order.filter((id) => kept.has(id))).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
  });

  it("refuses an endpoint off the push services' hosts and a subscription without a session; the input can't name a user", async () => {
    const a = await account();
    for (const bad of [
      { ...sub(), endpoint: "https://evil.example.com/push" },
      { ...sub(), endpoint: "https://fcm.googleapis.com@evil.com/x" },
      { ...sub(), userId: newId() },
    ]) {
      const res = await runAsPrincipal(a.principal, () => subscribePush(bad));
      expect(res).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    }
    await expect(subscribeToPush(a.scope, null, sub())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await rowsOf(a.userId)).toEqual([]);
  });

  it("Redis down: subscribe and unsubscribe fail closed with a friendly 503 and nothing changes", async () => {
    const a = await account();
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    faults.redisDown = down;
    expect(await runAsPrincipal(a.principal, () => subscribePush(sub()))).toMatchObject({
      ok: false,
      error: { code: "UNAVAILABLE" },
    });
    expect(
      await runAsPrincipal(a.principal, () => unsubscribePush({ endpoint: s.endpoint })),
    ).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await rowsOf(a.userId)).toHaveLength(1);
  });
});

describe("[P3-07] subscriptions follow their session (MUST 7)", () => {
  it("sign-out, revocation from another device and the session's purge remove the device's subscription", async () => {
    const a = await account();
    const other = await session(a.userId);
    const here = sub();
    const there = sub();
    await subscribeToPush(a.scope, a.sessionId, here);
    await subscribeToPush(a.scope, other, there);
    // Sign-out (or "sign out that device") deletes the session row; the foreign key removes its subscription.
    await db().delete(sessions).where(eq(sessions.id, other));
    expect((await rowsOf(a.userId)).map((r) => r.endpoint)).toEqual([here.endpoint]);
    await db().delete(sessions).where(eq(sessions.id, a.sessionId));
    expect(await rowsOf(a.userId)).toEqual([]);
  });

  it("an expired session can't take a subscription (RLS and the move definer check expiry)", async () => {
    const user = await makeUser();
    const expired = await session(user.id, -60_000);
    const scope = mintCustomerScope({ userId: user.id });
    await expect(subscribeToPush(scope, expired, sub())).rejects.toThrow();
    expect(await rowsOf(user.id)).toEqual([]);
  });
});

describe("[P3-07] walls: own rows, own live session, worker-only tables (MUST 6, RLS)", () => {
  it("B can't read, re-bind, delete or take over A's subscription through RLS", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    const [row] = await rowsOf(a.userId);
    if (!row) throw new Error("no row");
    const asB = <T>(f: (q: Parameters<Parameters<typeof withScope>[1]>[0]) => Promise<T>) =>
      withScope(b.scope, f);

    expect(await asB((q) => q.select().from(pushSubscriptions))).toEqual([]);
    const updated = await asB((q) =>
      q
        .update(pushSubscriptions)
        .set({ sessionId: b.sessionId })
        .where(eq(pushSubscriptions.id, row.id))
        .returning({ id: pushSubscriptions.id }),
    );
    expect(updated).toEqual([]);
    const deleted = await asB((q) =>
      q
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.id, row.id))
        .returning({ id: pushSubscriptions.id }),
    );
    expect(deleted).toEqual([]);
    expect(await unsubscribeFromPush(b.scope, s.endpoint)).toEqual({ removed: false });
    expect(await rowsOf(a.userId)).toHaveLength(1);

    // Inserting a row for A, or binding one's own row to A's session, is refused.
    await expect(
      asB((q) =>
        q.insert(pushSubscriptions).values({
          id: newId(),
          userId: a.userId,
          sessionId: a.sessionId,
          endpoint: endpoint(),
          ...browserKeys(),
        }),
      ),
    ).rejects.toThrow();
    await expect(
      asB((q) =>
        q.insert(pushSubscriptions).values({
          id: newId(),
          userId: b.userId,
          sessionId: a.sessionId,
          endpoint: endpoint(),
          ...browserKeys(),
        }),
      ),
    ).rejects.toThrow();
  });

  it("the guard keeps a subscription's user and endpoint fixed; the move definer refuses another session or scope", async () => {
    const a = await account();
    const b = await account();
    const s = sub();
    await subscribeToPush(a.scope, a.sessionId, s);
    expect(
      await dbError(
        db()
          .update(pushSubscriptions)
          .set({ userId: b.userId })
          .where(eq(pushSubscriptions.userId, a.userId)),
      ),
    ).toMatch(/never change/);
    // B calling the definer with A's session id: refused.
    expect(
      await dbError(
        transaction(b.scope, (tx) =>
          withScope(
            b.scope,
            (q) =>
              q.execute(
                sql`SELECT public.push_subscription_move(${newId()}::uuid, ${s.endpoint}, ${s.keys.p256dh},
                    ${s.keys.auth}, ${a.sessionId}::uuid)`,
              ),
            tx,
          ),
        ),
      ),
    ).toMatch(/not the caller's live session/);
    expect(await rowsOf(a.userId)).toHaveLength(1);
  });

  it("customers read no delivery or cap rows (worker only)", async () => {
    const a = await account();
    await subscribeToPush(a.scope, a.sessionId, sub());
    const [row] = await rowsOf(a.userId);
    const notificationId = newId();
    await db()
      .insert(pushDeliveries)
      .values({ notificationId, subscriptionId: row?.id ?? "", userId: a.userId });
    await db().insert(marketingPushLedger).values({ userId: a.userId, notificationId });
    expect(await dbError(withScope(a.scope, (q) => q.select().from(pushDeliveries)))).toMatch(
      /permission denied/,
    );
    expect(await dbError(withScope(a.scope, (q) => q.select().from(marketingPushLedger)))).toMatch(
      /permission denied/,
    );
  });

  it("a delivery row is unique per notification and device; a cap row per user and notification (MUST 10)", async () => {
    const a = await account();
    await subscribeToPush(a.scope, a.sessionId, sub());
    const [row] = await rowsOf(a.userId);
    const notificationId = newId();
    const delivery = { notificationId, subscriptionId: row?.id ?? "", userId: a.userId };
    await db().insert(pushDeliveries).values(delivery);
    await expect(db().insert(pushDeliveries).values(delivery)).rejects.toThrow();
    await db().insert(marketingPushLedger).values({ userId: a.userId, notificationId });
    await expect(
      db().insert(marketingPushLedger).values({ userId: a.userId, notificationId }),
    ).rejects.toThrow();
  });
});

describe("[P3-07] retention (MUST 16)", () => {
  it("purges deliveries and cap rows after 30 days and subscriptions unused for 90; the worker can't delete them sooner", async () => {
    const a = await account();
    await Promise.all([sub(), sub()].map((s) => subscribeToPush(a.scope, a.sessionId, s)));
    const [stale, fresh] = await rowsOf(a.userId);
    if (!stale || !fresh) throw new Error("rows");
    const day = 86_400_000;
    await db()
      .update(pushSubscriptions)
      .set({ lastUsedAt: new Date(Date.now() - 91 * day) })
      .where(eq(pushSubscriptions.id, stale.id));
    // A fresh failed delivery on the stale device: the purge's cascade (run as the table owner) still removes it.
    await db().insert(pushDeliveries).values({
      notificationId: newId(),
      subscriptionId: stale.id,
      userId: a.userId,
      status: "failed",
    });
    const oldN = newId();
    const newN = newId();
    await db()
      .insert(pushDeliveries)
      .values([
        {
          notificationId: oldN,
          subscriptionId: fresh.id,
          userId: a.userId,
          createdAt: new Date(Date.now() - 31 * day),
        },
        { notificationId: newN, subscriptionId: fresh.id, userId: a.userId },
      ]);
    await db()
      .insert(marketingPushLedger)
      .values([
        { userId: a.userId, notificationId: oldN, sentAt: new Date(Date.now() - 31 * day) },
        { userId: a.userId, notificationId: newN },
      ]);

    // The worker may not delete a fresh delivery or cap row (the guard repeats the cutoff).
    expect(
      await dbError(
        withScope(SYSTEM, (q) =>
          q.delete(pushDeliveries).where(eq(pushDeliveries.notificationId, newN)),
        ),
      ),
    ).toMatch(/30 days/);
    expect(
      await dbError(
        withScope(SYSTEM, (q) =>
          q.delete(marketingPushLedger).where(eq(marketingPushLedger.notificationId, newN)),
        ),
      ),
    ).toMatch(/30 days/);

    for (const rule of ["pushSubscriptions", "pushDeliveries", "marketingPushLedger"] as const)
      while ((await purgeBatch(SYSTEM, rule, 1000)) > 0);

    expect((await rowsOf(a.userId)).map((r) => r.id)).toEqual([fresh.id]);
    const deliveries = await db()
      .select({ n: pushDeliveries.notificationId })
      .from(pushDeliveries)
      .where(eq(pushDeliveries.userId, a.userId));
    expect(deliveries).toEqual([{ n: newN }]);
    const ledger = await db()
      .select({ n: marketingPushLedger.notificationId })
      .from(marketingPushLedger)
      .where(and(eq(marketingPushLedger.userId, a.userId)));
    expect(ledger).toEqual([{ n: newN }]);
  });
});

describe("[P5-02] push restored after the phone cleared the site's storage (plan §5 H1, M2, M3)", () => {
  type Account = Awaited<ReturnType<typeof account>>;
  const restorable = async (a: Account): Promise<boolean> => {
    const res = await runAsPrincipal(a.principal, () => pushRestorable({}));
    if (!res.ok) throw new Error(res.error.code);
    return res.data.restorable;
  };

  it("[P5-02] the session that turned it on gets it back, in place of its old row", async () => {
    const a = await account();
    expect(await restorable(a)).toBe(false);
    await runAsPrincipal(a.principal, () => subscribePush(sub()));
    expect(await restorable(a)).toBe(true);
    const again = sub();
    expect(await runAsPrincipal(a.principal, () => restorePush(again))).toEqual({
      ok: true,
      data: { restored: true },
    });
    expect(await rowsOf(a.userId)).toMatchObject([
      { endpoint: again.endpoint, sessionId: a.sessionId },
    ]);
  });

  it("[P5-02] another session of the same person, and another person, get nothing from that cookie", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    await runAsPrincipal(a.principal, () => subscribePush(sub()));
    const before = await rowsOf(a.userId);
    const later = await session(a.userId);
    const principal = await loadPrincipal({
      userId: a.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
      sessionId: later,
    });
    for (const who of [{ ...a, sessionId: later, principal }, b]) {
      expect(await restorable(who)).toBe(false);
      expect(await runAsPrincipal(who.principal, () => restorePush(sub()))).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }
    expect(await rowsOf(a.userId)).toEqual(before);
    expect(await rowsOf(b.userId)).toEqual([]);
  });

  it("[P5-02] never a move: someone else's endpoint is refused, even with the same keys, and nothing changes", async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const theirs = sub();
    await subscribeToPush(b.scope, b.sessionId, theirs);
    await runAsPrincipal(a.principal, () => subscribePush(sub()));
    const [mine, others] = [await rowsOf(a.userId), await rowsOf(b.userId)];
    expect(await runAsPrincipal(a.principal, () => restorePush(theirs))).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    expect(await rowsOf(a.userId)).toEqual(mine);
    expect(await rowsOf(b.userId)).toEqual(others);
  });

  it("[P5-02] turned off, with or without the endpoint: the session's device goes and is not restored", async () => {
    for (const withEndpoint of [true, false]) {
      const a = await account();
      const s = sub();
      const other = sub();
      await subscribeToPush(a.scope, await session(a.userId), other);
      await runAsPrincipal(a.principal, () => subscribePush(s));
      expect(
        await runAsPrincipal(a.principal, () =>
          unsubscribePush(withEndpoint ? { endpoint: s.endpoint } : {}),
        ),
      ).toEqual({ ok: true, data: { removed: true } });
      expect((await rowsOf(a.userId)).map((r) => r.endpoint)).toEqual([other.endpoint]);
      expect(await restorable(a)).toBe(false);
    }
  });

  it("[P5-02] a re-bind remembers the new session; one that finds no row forgets", async () => {
    const a = await account();
    const s = sub();
    await subscribeToPush(a.scope, await session(a.userId), s);
    await runAsPrincipal(a.principal, () => subscribePush({ ...s, rebind: true }));
    expect(await restorable(a)).toBe(true);
    await unsubscribeFromPush(a.scope, s.endpoint);
    await runAsPrincipal(a.principal, () => subscribePush({ ...s, rebind: true }));
    expect(await restorable(a)).toBe(false);
  });

  it("[P5-02] Redis down: neither answers (fail closed) and nothing is stored", async () => {
    const a = await account();
    await runAsPrincipal(a.principal, () => subscribePush(sub()));
    const before = await rowsOf(a.userId);
    faults.redisDown = down;
    expect(await runAsPrincipal(a.principal, () => pushRestorable({}))).toMatchObject({
      ok: false,
    });
    expect(await runAsPrincipal(a.principal, () => restorePush(sub()))).toMatchObject({
      ok: false,
    });
    expect(await rowsOf(a.userId)).toEqual(before);
  });
});

describe("[P5-14] push for a team account whose second step is still open (fu-B-p513low2 LOW 1 and 2)", () => {
  const PASSWORD_ONLY = {
    ok: false,
    error: { code: "MFA_REQUIRED", message: expect.stringContaining("two-step") as string },
  };
  /** The account as its password alone leaves it: signed in, second step open. */
  async function passwordOnly(make: (userId: string) => Promise<unknown>) {
    const user = await makeUser({ password: null });
    await make(user.id);
    const sessionId = await session(user.id);
    const base = { userId: user.id, sessionCreatedAt: new Date(), sessionId };
    return {
      userId: user.id,
      sessionId,
      scope: mintCustomerScope({ userId: user.id }),
      open: await loadPrincipal({ ...base, mfaVerified: false }),
      verified: await loadPrincipal({ ...base, mfaVerified: true }),
    };
  }
  const suspended = async (userId: string): Promise<void> => {
    const shop = await makeShop();
    await makeStaff(shop.id, userId);
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, userId));
  };

  it("[P5-14] an active owner, a suspended member and a password with no role yet are refused; nothing is stored", async () => {
    const accountsOf = [
      await passwordOnly(async (id) => makeStaff((await makeShop()).id, id, "owner")),
      await passwordOnly(suspended),
      await passwordOnly((id) =>
        db().insert(accounts).values({ userId: id, providerId: "credential", accountId: id }),
      ),
    ];
    for (const a of accountsOf) {
      expect(await runAsPrincipal(a.open, () => subscribePush(sub()))).toMatchObject(PASSWORD_ONLY);
      expect(
        await runAsPrincipal(a.open, () => subscribePush({ ...sub(), rebind: true })),
      ).toMatchObject(PASSWORD_ONLY);
      expect(await runAsPrincipal(a.open, () => pushRestorable({}))).toMatchObject(PASSWORD_ONLY);
      expect(await rowsOf(a.userId)).toEqual([]);
    }
  });

  it("[P5-14] a session's own push cookie doesn't open restorePush either; turning push off always works", async () => {
    const a = await passwordOnly(suspended);
    const s = sub();
    // The cookie is this very session's: with the second step done the restore would go through.
    expect(await runAsPrincipal(a.verified, () => subscribePush(s))).toMatchObject({ ok: true });
    const before = await rowsOf(a.userId);
    expect(await runAsPrincipal(a.open, () => restorePush(sub()))).toMatchObject(PASSWORD_ONLY);
    expect(await rowsOf(a.userId)).toEqual(before);
    expect(await runAsPrincipal(a.verified, () => restorePush(sub()))).toMatchObject({ ok: true });
    expect(await runAsPrincipal(a.open, () => unsubscribePush({}))).toEqual({
      ok: true,
      data: { removed: true },
    });
    expect(await rowsOf(a.userId)).toEqual([]);
  });

  it("[P5-14] a customer has no second step: subscribe, re-bind and restore go on as before", async () => {
    const c = await passwordOnly(() => Promise.resolve());
    const s = sub();
    expect(await runAsPrincipal(c.open, () => subscribePush(s))).toMatchObject({ ok: true });
    expect(await runAsPrincipal(c.open, () => subscribePush({ ...s, rebind: true }))).toMatchObject(
      {
        ok: true,
        data: { subscribed: true },
      },
    );
    expect(await runAsPrincipal(c.open, () => pushRestorable({}))).toEqual({
      ok: true,
      data: { restorable: true },
    });
    expect(await runAsPrincipal(c.open, () => restorePush(sub()))).toMatchObject({ ok: true });
  });
});
