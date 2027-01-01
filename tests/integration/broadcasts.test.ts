import { createECDH, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROADCAST_MESSAGES as M, type BroadcastDraftInput } from "@/lib/broadcast-text";
import { newId } from "@/lib/id";
import { addDays, londonDate, londonWall } from "@/lib/time";
import { storeStepUpGrant } from "@/server/auth/step-up";
import {
  type AdminScope,
  mintAdminScope,
  mintShopScope,
  mintViewAsScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  broadcastShops,
  broadcasts,
  featureFlags,
  notifications,
  outbox,
  pushSubscriptions,
  sessions,
  shopStaff,
  shops,
  users,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { fakePushSink, fakePushTransport } from "@/server/integrations/push";
import { deliverPush, type PushJob } from "@/server/jobs/push-dispatch";
import { sendBroadcast, sendDueBroadcasts } from "@/server/services/broadcast-send";
import {
  broadcastStepUp,
  cancelBroadcast,
  createBroadcast,
  loadBroadcastBanner,
} from "@/server/services/broadcasts";
import { makeAdmin, makeShop, makeStaff, makeUser, setShopPlan } from "@/server/testing/factories";

const alerts = vi.hoisted(() => ({ opsAlert: vi.fn(), securityAlert: vi.fn() }));
vi.mock("@/server/security/alert", () => alerts);

/**
 * [P4-09] step G: platform broadcasts end to end below the UI (plan docs/plans/p4-09.md §4, §6, §10). The admin owner's
 * create (step-up bound to content, 5-waiting cap under a lock, ops alert), cancel (row lock, database clock), and the
 * send job: targeting by the plan matrix (MUST 4 keyset paging in SQL), idempotency under doubled and crashed jobs
 * (MUST 5), recipients (SHOULD 10), push through P3-07's dispatcher, no email, the emergency stop (NOTE 18), UK time.
 */
const SYSTEM = systemScope("broadcast tests");
const MIN = 60_000;
const HOUR = 60 * MIN;
const IP = "203.0.113.9";

type ShopStatus = "pending" | "active" | "restricted" | "suspended" | "closed";

beforeEach(async () => {
  fakePushSink.reset();
  alerts.opsAlert.mockClear();
  // Each test counts the shops it makes: every other shop is set aside (suspended: never paged by the send).
  await db().execute(sql`DELETE FROM broadcasts`);
  await db()
    .update(shops)
    .set({ status: "suspended" })
    .where(sql`${shops.status} NOT IN ('suspended', 'closed')`);
  await db().delete(featureFlags).where(eq(featureFlags.key, "broadcasts_paused"));
});
afterEach(async () => {
  fakePushSink.reset();
  await db().delete(featureFlags).where(eq(featureFlags.key, "broadcasts_paused"));
});

async function adminOwner(role: "owner" | "support" = "owner"): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

const draft = (over: Partial<BroadcastDraftInput> = {}): BroadcastDraftInput => ({
  title: "Planned maintenance tonight",
  body: "The app may be slow from 10pm to 11pm.\nApprovals still work.",
  when: { kind: "now" },
  showDays: 7,
  ...over,
});

/** UK date and time of an instant (minute precision). */
function ukParts(at: Date): { day: string; time: string } {
  const wall = new Date(londonWall(at.getTime())).toISOString();
  return { day: wall.slice(0, 10), time: wall.slice(11, 16) };
}

/** Confirms the step-up for this exact draft, then creates it (as the composer does). */
async function create(scope: AdminScope, d: BroadcastDraftInput = draft(), now = new Date()) {
  const sessionId = newId();
  await storeStepUpGrant({ sessionId, userId: scope.userId, ...broadcastStepUp(d) });
  return createBroadcast(scope, { ...d, sessionId, ip: IP }, now);
}

/** A broadcast already due by the database clock: scheduled for 10 minutes ago from a clock an hour back. */
const createDue = (scope: AdminScope, over: Partial<BroadcastDraftInput> = {}) =>
  create(
    scope,
    draft({ when: { kind: "at", ...ukParts(new Date(Date.now() - 10 * MIN)) }, ...over }),
    new Date(Date.now() - HOUR),
  );

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected an AppError");
}

/**
 * A shop in a given effective status: stored status plus plan dates (expiring 5 days out, grace, lapsed: the dates
 * decide unless the status is admin-held, so a stored `restricted` shop gets lapsed dates too).
 */
async function shopIn(
  kind: ShopStatus | "expiring" | "grace" | "lapsed",
): Promise<{ id: string; ownerId: string }> {
  const stored: ShopStatus =
    kind === "expiring" || kind === "grace" || kind === "lapsed" ? "active" : kind;
  const shop = await makeShop({ status: stored });
  const today = londonDate(new Date());
  const expiresOn =
    kind === "expiring"
      ? addDays(today, 5)
      : kind === "grace"
        ? addDays(today, -3)
        : kind === "lapsed" || kind === "restricted"
          ? addDays(today, -20)
          : addDays(today, 60);
  await setShopPlan(shop.id, { type: "monthly", expiresOn, setOn: addDays(expiresOn, -30) });
  const owner = await makeUser();
  await makeStaff(shop.id, owner.id, "owner");
  return { id: shop.id, ownerId: owner.id };
}

/** Many bare shops in one status (no team), created in order so their ids ascend. */
async function bareShops(n: number, status: ShopStatus): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 25) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(25, n - i) }, () => makeShop({ status })),
    );
    ids.push(...batch.map((s) => s.id).sort());
  }
  return ids;
}

const reachedShops = async (broadcastId: string): Promise<string[]> =>
  (
    await db()
      .select({ shopId: broadcastShops.shopId })
      .from(broadcastShops)
      .where(eq(broadcastShops.broadcastId, broadcastId))
  ).map((r) => r.shopId);

const noticesOf = (broadcastId: string) =>
  db()
    .select({ id: notifications.id, userId: notifications.userId, shopId: notifications.shopId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, "broadcast"),
        sql`${notifications.payload}->>'broadcastId' = ${broadcastId}`,
      ),
    );

const rowOf = async (id: string) => {
  const [row] = await db().select().from(broadcasts).where(eq(broadcasts.id, id));
  if (!row) throw new Error("no broadcast row");
  return row;
};

const auditOf = (id: string, action: string) =>
  db()
    .select({ meta: auditLogs.meta, actorId: auditLogs.actorId })
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, id), eq(auditLogs.action, action)));

const setPaused = (enabled: boolean) =>
  db()
    .insert(featureFlags)
    .values({ key: "broadcasts_paused", enabled })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });

describe("[P4-09] broadcasts: targeting by the plan matrix (PRODUCT §15, §16)", () => {
  it("[P4-09] MUST 4: 200 restricted shops before the active ones — every active shop reached", async () => {
    const admin = await adminOwner();
    const restricted = await bareShops(200, "restricted");
    const active = await bareShops(30, "active");
    // The SQL pages in id order: the first two pages (200 shops) hold no reachable shop.
    expect(restricted.every((r) => active.every((a) => r < a))).toBe(true);
    const { broadcastId } = await createDue(admin);
    const result = await sendBroadcast(SYSTEM, broadcastId);
    expect(result.status).toBe("sent");
    expect((await reachedShops(broadcastId)).sort()).toEqual([...active].sort());
    const row = await rowOf(broadcastId);
    expect(row).toMatchObject({ status: "sent", shopsReached: 30 });
    expect(row.sendCursor).toBe(active.at(-1));
  });

  it("[P4-09] active, expiring and grace shops are reached; restricted (stored or lapsed), suspended, closed and pending are not; a shop closed after scheduling isn't", async () => {
    const admin = await adminOwner();
    const reach = await Promise.all([shopIn("active"), shopIn("expiring"), shopIn("grace")]);
    const skip = await Promise.all([
      shopIn("restricted"),
      shopIn("lapsed"),
      shopIn("suspended"),
      shopIn("closed"),
      shopIn("pending"),
    ]);
    const closing = await shopIn("active");
    const { broadcastId } = await createDue(admin);
    await db()
      .update(shops)
      .set({ status: "closed" })
      .where(sql`${shops.id} = ${closing.id}::uuid`);
    await sendBroadcast(SYSTEM, broadcastId);

    expect((await reachedShops(broadcastId)).sort()).toEqual(reach.map((s) => s.id).sort());
    const notified = (await noticesOf(broadcastId)).map((n) => n.userId).sort();
    expect(notified).toEqual(reach.map((s) => s.ownerId).sort());
    for (const s of [...skip, closing]) expect(notified).not.toContain(s.ownerId);
    expect(await rowOf(broadcastId)).toMatchObject({
      status: "sent",
      shopsReached: 3,
      recipients: 3,
    });
    const [sent] = await auditOf(broadcastId, "broadcast.sent");
    expect(sent?.meta).toMatchObject({ shopsReached: 3, recipients: 3 });
  });

  it("[P4-09] no email: zero outbox rows on the email queue; one inbox notice per person, shop not named", async () => {
    const admin = await adminOwner();
    const a = await shopIn("active");
    const { broadcastId } = await createDue(admin);
    const emailBefore = await db().$count(outbox, eq(outbox.queue, "email"));
    await sendBroadcast(SYSTEM, broadcastId);
    expect(await db().$count(outbox, eq(outbox.queue, "email"))).toBe(emailBefore);
    const [notice] = await noticesOf(broadcastId);
    expect(notice).toMatchObject({ userId: a.ownerId, shopId: null });
  });
});

describe("[P4-09] broadcasts: recipients and push (SHOULD 10)", () => {
  /** One signed-in browser of a team member (second factor done) with a push subscription. */
  async function subscribe(userId: string): Promise<void> {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const [session] = await db()
      .insert(sessions)
      .values({
        userId,
        token: `push_${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 30 * 24 * HOUR),
        mfaVerified: true,
      })
      .returning({ id: sessions.id });
    await db()
      .insert(pushSubscriptions)
      .values({
        userId,
        sessionId: session?.id ?? "",
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`,
        p256dh: ecdh.getPublicKey().toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
      });
  }

  it("[P4-09] inactive, blocked and erased staff get no notice; staff at two shops one notice; recipients counts inserted rows only", async () => {
    const admin = await adminOwner();
    const [s1, s2] = await Promise.all([shopIn("active"), shopIn("active")]);
    const both = await makeUser();
    await makeStaff(s1.id, both.id);
    await makeStaff(s2.id, both.id);
    const [inactive, blocked, erased] = await Promise.all([makeUser(), makeUser(), makeUser()]);
    await makeStaff(s1.id, inactive.id, "staff", { active: false });
    await makeStaff(s1.id, blocked.id);
    await makeStaff(s2.id, erased.id);
    await db().update(users).set({ blockedAt: new Date() }).where(eq(users.id, blocked.id));
    await db().update(users).set({ erasedAt: new Date() }).where(eq(users.id, erased.id));

    const { broadcastId } = await createDue(admin);
    const result = await sendBroadcast(SYSTEM, broadcastId);
    const notified = (await noticesOf(broadcastId)).map((n) => n.userId).sort();
    expect(notified).toEqual([s1.ownerId, s2.ownerId, both.id].sort());
    expect(result.recipients).toBe(3);
    expect(await rowOf(broadcastId)).toMatchObject({ shopsReached: 2, recipients: 3 });
  });

  it("[P4-09] push only to people with a live device: staff at two shops gets one notice and one push per device", async () => {
    const admin = await adminOwner();
    const [s1, s2] = await Promise.all([shopIn("active"), shopIn("active")]);
    const both = await makeUser();
    await makeStaff(s1.id, both.id);
    await makeStaff(s2.id, both.id);
    await subscribe(both.id);
    await subscribe(both.id);
    await subscribe(s1.ownerId);
    const { broadcastId } = await createDue(admin);
    await sendBroadcast(SYSTEM, broadcastId);

    const ids = (await noticesOf(broadcastId)).map((n) => n.id);
    expect(ids).toHaveLength(3);
    const jobs = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "push-system"),
          sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param(ids)}::text[]`,
        ),
      );
    expect(jobs).toHaveLength(1);
    const job = (jobs[0]?.payload as { data: PushJob }).data;
    const noon = new Date("2026-12-14T12:00:00Z");
    const result = await deliverPush(job, null, {
      transport: fakePushTransport,
      origin: "https://moz.test",
      now: () => noon,
    });
    expect(result).toMatchObject({ sent: 3 });
    const pushed = fakePushSink.list().map((p) => p.payload as Record<string, string>);
    expect(pushed).toHaveLength(3);
    for (const msg of pushed)
      expect(msg).toMatchObject({
        title: "Planned maintenance tonight",
        body: "The app may be slow from 10pm to 11pm.",
        path: "/dashboard",
      });
  });
});

describe("[P4-09] broadcasts: batched, idempotent, resumable (MUST 5)", () => {
  async function bigBroadcast() {
    const admin = await adminOwner();
    const ids = await bareShops(250, "active");
    // Ten owners on shops spread over the three pages, and one person on two shops' teams (pages 1 and 3).
    const people: string[] = [];
    for (const i of [0, 30, 60, 99, 100, 140, 199, 200, 230, 249]) {
      const u = await makeUser();
      await makeStaff(ids[i] ?? "", u.id, "owner");
      people.push(u.id);
    }
    const twice = await makeUser();
    await makeStaff(ids[10] ?? "", twice.id);
    await makeStaff(ids[220] ?? "", twice.id);
    people.push(twice.id);
    const { broadcastId } = await createDue(admin);
    return { broadcastId, shopIds: ids, people };
  }

  async function expectSentOnce(broadcastId: string, shopIds: string[], people: string[]) {
    expect((await reachedShops(broadcastId)).sort()).toEqual([...shopIds].sort());
    const notices = await noticesOf(broadcastId);
    expect(notices.map((n) => n.userId).sort()).toEqual([...people].sort());
    expect(await rowOf(broadcastId)).toMatchObject({
      status: "sent",
      shopsReached: 250,
      recipients: people.length,
    });
    expect(await auditOf(broadcastId, "broadcast.sent")).toHaveLength(1);
  }

  it("[P4-09] 250 shops (3 pages): the job run twice and by two workers in parallel → one notice per person, 250 rows, right counts", async () => {
    const { broadcastId, shopIds, people } = await bigBroadcast();
    const [a, b] = await Promise.all([
      sendBroadcast(SYSTEM, broadcastId),
      sendBroadcast(SYSTEM, broadcastId),
    ]);
    expect(a.recipients + b.recipients).toBe(people.length);
    expect(await sendBroadcast(SYSTEM, broadcastId)).toEqual({ status: "sent", recipients: 0 });
    await expectSentOnce(broadcastId, shopIds, people);
  });

  it("[P4-09] crash after page 1 (row left sending): the paused sweep does nothing; unpaused, it resumes from the cursor", async () => {
    const { broadcastId, shopIds, people } = await bigBroadcast();
    let pages = 0;
    const crashOnPage2 = () => {
      pages += 1;
      if (pages === 2) throw new Error("worker died");
      return new Date();
    };
    await expect(sendBroadcast(SYSTEM, broadcastId, crashOnPage2)).rejects.toThrow("worker died");
    const half = await rowOf(broadcastId);
    expect(half).toMatchObject({ status: "sending", shopsReached: 100 });
    expect(half.sendCursor).toBe(shopIds[99]);

    // NOTE 18: the emergency stop holds it where it is.
    await setPaused(true);
    expect(await sendDueBroadcasts(SYSTEM)).toMatchObject({ paused: true, sent: 0 });
    expect(await sendBroadcast(SYSTEM, broadcastId)).toEqual({ status: "paused", recipients: 0 });
    expect(await rowOf(broadcastId)).toMatchObject({ status: "sending", sendCursor: shopIds[99] });

    await setPaused(false);
    expect(await sendDueBroadcasts(SYSTEM)).toMatchObject({ paused: false, sent: 1, failed: 0 });
    await expectSentOnce(broadcastId, shopIds, people);
  });
});

describe("[P4-09] broadcasts: create (SHOULD 8, SHOULD 11, MUST 7)", () => {
  it("[P4-09] scheduled raises opsAlert, writes broadcast.scheduled; Send now queues the send job", async () => {
    const admin = await adminOwner();
    const { broadcastId, sendAt } = await create(admin);
    expect(alerts.opsAlert).toHaveBeenCalledWith("broadcast.scheduled", {
      broadcastId,
      sendAt: sendAt.toISOString(),
      adminId: admin.userId,
    });
    const [a] = await auditOf(broadcastId, "broadcast.scheduled");
    expect(a).toMatchObject({ actorId: admin.userId, meta: { now: true } });
    const jobs = await db()
      .select({ payload: outbox.payload, scopeKind: outbox.scopeKind })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "broadcast"),
          sql`${outbox.payload}->'data'->>'broadcastId' = ${broadcastId}`,
        ),
      );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.scopeKind).toBe("admin");
    // The row: normalised text, 7 days of banner from the send.
    const row = await rowOf(broadcastId);
    expect(row.showUntil.getTime() - row.sendAt.getTime()).toBe(7 * 24 * HOUR);
  });

  it("[P4-09] a grant for content A is refused for content B (MFA_REQUIRED, nothing saved)", async () => {
    const admin = await adminOwner();
    const sessionId = newId();
    await storeStepUpGrant({ sessionId, userId: admin.userId, ...broadcastStepUp(draft()) });
    const err = await appError(() =>
      createBroadcast(admin, { ...draft({ body: "Something else." }), sessionId, ip: IP }),
    );
    expect(err.code).toBe("MFA_REQUIRED");
    expect(await db().$count(broadcasts)).toBe(0);
    expect(alerts.opsAlert).not.toHaveBeenCalled();
    // The same content after normalisation uses the grant.
    const ok = await createBroadcast(admin, {
      ...draft({ title: "  Planned maintenance tonight\u200E" }),
      sessionId,
      ip: IP,
    });
    expect(ok.broadcastId).toBeTruthy();
  });

  it("[P4-09] link-like text and bad times are refused (VALIDATION); support can't create (FORBIDDEN)", async () => {
    const admin = await adminOwner();
    expect((await appError(() => create(admin, draft({ body: "Call 07700 900123" })))).code).toBe(
      "VALIDATION",
    );
    const past = await appError(() =>
      create(admin, draft({ when: { kind: "at", ...ukParts(new Date(Date.now() - HOUR)) } })),
    );
    expect(past.code).toBe("VALIDATION");
    const support = await adminOwner("support");
    expect((await appError(() => create(support))).code).toBe("FORBIDDEN");
    expect(await db().$count(broadcasts)).toBe(0);
  });

  it("[P4-09] six parallel creates with 4 waiting → exactly 1 succeeds", async () => {
    const first = await adminOwner();
    const later = Date.now() + 2 * HOUR;
    for (let i = 0; i < 4; i += 1)
      await create(
        first,
        draft({
          title: `Notice ${"abcd"[i] ?? ""}`,
          when: { kind: "at", ...ukParts(new Date(later)) },
        }),
      );
    const second = await adminOwner();
    const results = await Promise.allSettled(
      ["one", "two", "three", "four", "five", "six"].map((t) =>
        create(
          second,
          draft({ title: `Parallel ${t}`, when: { kind: "at", ...ukParts(new Date(later)) } }),
        ),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    for (const r of refused) {
      const reason = r.reason as AppError;
      expect(reason).toBeInstanceOf(AppError);
      expect(reason.code).toBe("CONFLICT");
      expect(reason.message).toBe(M.tooMany);
    }
    expect(await db().$count(broadcasts)).toBe(5);
  });

  it("[P4-09] Europe/London: 01:30 on 28 Mar 2027 (spring gap) refused; 01:30 on 25 Oct 2026 = the first (BST) instant", async () => {
    const admin = await adminOwner();
    const gap = await appError(() =>
      create(
        admin,
        draft({ when: { kind: "at", day: "2027-03-28", time: "01:30" } }),
        new Date("2027-03-27T12:00:00Z"),
      ),
    );
    expect(gap.code).toBe("VALIDATION");
    expect(gap.fieldErrors?.when?.[0]).toContain("clocks go forward");
    const autumn = await create(
      admin,
      draft({ when: { kind: "at", day: "2026-10-25", time: "01:30" } }),
      new Date("2026-10-24T12:00:00Z"),
    );
    expect(autumn.sendAt.toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("[P4-09] the sweep sends at UK time: a due broadcast goes, one an hour ahead waits", async () => {
    const admin = await adminOwner();
    await shopIn("active");
    const due = await createDue(admin);
    const ahead = await create(
      admin,
      draft({ title: "Later", when: { kind: "at", ...ukParts(new Date(Date.now() + HOUR)) } }),
    );
    expect(await sendDueBroadcasts(SYSTEM)).toMatchObject({ sent: 1, failed: 0, paused: false });
    expect((await rowOf(due.broadcastId)).status).toBe("sent");
    expect((await rowOf(ahead.broadcastId)).status).toBe("scheduled");
  });
});

describe("[P4-09] broadcasts: cancel (MUST 7, SHOULD 9)", () => {
  it("[P4-09] cancel before send_at → never sent; a second admin owner can cancel; twice → CONFLICT", async () => {
    const author = await adminOwner();
    const other = await adminOwner();
    await shopIn("active");
    const { broadcastId } = await create(
      author,
      draft({ when: { kind: "at", ...ukParts(new Date(Date.now() + 5 * MIN)) } }),
    );
    expect(await cancelBroadcast(other, { broadcastId, ip: IP })).toEqual({ status: "cancelled" });
    const row = await rowOf(broadcastId);
    expect(row).toMatchObject({ status: "cancelled", cancelledBy: other.userId });
    const [a] = await auditOf(broadcastId, "broadcast.cancelled");
    expect(a?.actorId).toBe(other.userId);
    const again = await appError(() => cancelBroadcast(author, { broadcastId, ip: IP }));
    expect(again).toMatchObject({ code: "CONFLICT", message: M.alreadyCancelled });
    // Its time passes: the sweep never picks a cancelled one.
    await db()
      .update(broadcasts)
      .set({ sendAt: new Date(Date.now() - MIN) })
      .where(eq(broadcasts.id, broadcastId));
    expect(await sendDueBroadcasts(SYSTEM)).toMatchObject({ sent: 0 });
    expect(await sendBroadcast(SYSTEM, broadcastId)).toEqual({
      status: "cancelled",
      recipients: 0,
    });
    expect(await reachedShops(broadcastId)).toEqual([]);
  });

  it("[P4-09] cancel at or after send_at → CONFLICT (by the database clock); unknown → NOT_FOUND; support → FORBIDDEN", async () => {
    const admin = await adminOwner();
    const { broadcastId } = await createDue(admin);
    const late = await appError(() => cancelBroadcast(admin, { broadcastId, ip: IP }));
    expect(late).toMatchObject({ code: "CONFLICT", message: M.alreadySent });
    expect((await rowOf(broadcastId)).status).toBe("scheduled");
    expect(
      (await appError(() => cancelBroadcast(admin, { broadcastId: newId(), ip: IP }))).code,
    ).toBe("NOT_FOUND");
    const support = await adminOwner("support");
    expect((await appError(() => cancelBroadcast(support, { broadcastId, ip: IP }))).code).toBe(
      "FORBIDDEN",
    );
    expect(await auditOf(broadcastId, "broadcast.cancelled")).toHaveLength(0);
  });

  it("[P4-09] cancel ∥ sweep at send_at → exactly one of cancelled / sent", async () => {
    const admin = await adminOwner();
    const shop = await shopIn("active");
    for (const offsetMs of [-150, 0, 150]) {
      const id = newId();
      // Seeded by the owner role: due 300 ms from now by the database clock.
      await db().execute(sql`
        INSERT INTO broadcasts (id, title, body, send_at, show_until, created_by)
        VALUES (${id}::uuid, 'Race', 'Body', clock_timestamp() + interval '300 milliseconds',
                clock_timestamp() + interval '2 days', ${admin.userId}::uuid)`);
      await new Promise((r) => setTimeout(r, 300 + offsetMs));
      const [cancel, send] = await Promise.allSettled([
        cancelBroadcast(admin, { broadcastId: id, ip: IP }),
        sendBroadcast(SYSTEM, id),
      ]);
      const row = await rowOf(id);
      if (cancel.status === "fulfilled") {
        expect(row.status).toBe("cancelled");
        expect(await reachedShops(id)).toEqual([]);
      } else {
        expect((cancel.reason as AppError).code).toBe("CONFLICT");
        // Not due yet when the job looked: the sweep sends it once it is.
        if (row.status === "scheduled") await sendBroadcast(SYSTEM, id);
        expect((await rowOf(id)).status).toBe("sent");
        expect(await reachedShops(id)).toEqual([shop.id]);
      }
      expect(send.status).toBe("fulfilled");
    }
  });
});

describe("[P4-09] broadcasts: the dashboard banner (SHOULD 12)", () => {
  it("[P4-09] readBroadcastBanner returns only title, body, show_until; the team and view-as read it, another shop nothing", async () => {
    const admin = await adminOwner();
    const mine = await shopIn("active");
    const { broadcastId } = await createDue(admin, { title: "<script>window.__xss=1</script>" });
    await sendBroadcast(SYSTEM, broadcastId);
    const team = mintShopScope({ userId: mine.ownerId, shopId: mine.id, role: "owner" });
    const banner = await loadBroadcastBanner(team);
    expect(banner && Object.keys(banner).sort()).toEqual(["body", "showUntil", "title"]);
    expect(banner?.title).toBe("<script>window.__xss=1</script>");

    // Another shop (made after the send) sees nothing.
    const other = await shopIn("active");
    expect(
      await loadBroadcastBanner(
        mintShopScope({ userId: other.ownerId, shopId: other.id, role: "owner" }),
      ),
    ).toBeNull();

    // An admin owner viewing as the shop reads it through app_read_shop_id().
    const viewer = await adminOwner();
    const sessionId = newId();
    await db().execute(sql`
      INSERT INTO sessions (id, user_id, token, expires_at)
      VALUES (${sessionId}::uuid, ${viewer.userId}::uuid, ${`t_${newId()}`}, now() + interval '1 hour')`);
    const viewSessionId = newId();
    await db().execute(sql`
      INSERT INTO admin_view_sessions (id, admin_user_id, shop_id, auth_session_id, expires_at)
      VALUES (${viewSessionId}::uuid, ${viewer.userId}::uuid, ${mine.id}::uuid, ${sessionId}::uuid,
              now() + interval '30 minutes')`);
    const viewAs = mintViewAsScope({
      userId: viewer.userId,
      adminRole: "owner",
      shopId: mine.id,
      viewSessionId,
    });
    expect((await loadBroadcastBanner(viewAs))?.title).toBe("<script>window.__xss=1</script>");
    expect(await db().$count(shopStaff, eq(shopStaff.shopId, mine.id))).toBe(1);
  });
});
