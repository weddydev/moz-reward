import { createECDH, randomBytes } from "node:crypto";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { pushTtlSeconds } from "@/lib/push-schedule";
import { londonDate, londonInstant } from "@/lib/time";
import { mintCustomerScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  accounts,
  adminMembers,
  announcements,
  shopNotices,
  customerProfiles,
  marketingConsents,
  marketingPushLedger,
  memberships,
  notifications,
  offers,
  outbox,
  privateOfferTargets,
  pushDeliveries,
  pushSubscriptions,
  sessions,
  shops,
  suggestions,
} from "@/server/db/schema";
import { fakePushSink, fakePushTransport } from "@/server/integrations/push";
import { JobDeferral } from "@/server/jobs/defer";
import { deliverPush, type PushJob, PUSH_LEASE_MS } from "@/server/jobs/push-dispatch";
import { notifyMarketing } from "@/server/notifications/marketing";
import { notify } from "@/server/notifications/notify";
import { PUSH_PAYLOAD_MAX_BYTES, pushTopic } from "@/server/notifications/push-payload";
import {
  NOTIFICATION_TYPES,
  type MarketingType,
  type NotificationType,
} from "@/server/notifications/types";
import { transaction } from "@/server/repos/_base";
import {
  admitToPushCap,
  claimPushDelivery,
  insertPushDeliveries,
  pendingPushDeliveries,
  settlePushDelivery,
} from "@/server/repos/push-dispatch";
import type * as AlertModule from "@/server/security/alert";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import { deliverPrivateOffer } from "@/server/services/private-offers";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
  setCustomerPhone,
} from "@/server/testing/factories";
import { sampleNotificationPayloads } from "@/server/testing/notification-samples";

/**
 * P3-07 step B: the push channel of the dispatch interface (security design MUSTs 3, 4, 7, 9–12; C-126, C-140).
 * Jobs run here straight from the outbox rows `notify()` / `notifyMarketing()` wrote, with an injected clock and the
 * fake push transport (no network).
 */
const alerts = vi.hoisted(() => ({ calls: [] as Array<{ event: string; detail: unknown }> }));
vi.mock("@/server/security/alert", async (importOriginal) => {
  const actual = await importOriginal<typeof AlertModule>();
  return {
    ...actual,
    opsAlert: (event: AlertModule.OpsAlertEvent, detail: Record<string, unknown>) => {
      alerts.calls.push({ event, detail });
    },
  };
});

const SYSTEM = systemScope("push dispatch tests");
const ORIGIN = "https://moz.test";
const HOUR = 3_600_000;
/** Today's 12:00 UK time: inside every test offer's window and outside quiet hours. */
const NOON = new Date(londonInstant(Date.parse(`${londonDate(new Date())}T12:00:00Z`)));

beforeEach(() => {
  fakePushSink.reset();
  alerts.calls.length = 0;
});
afterEach(() => {
  fakePushSink.reset();
});

const keys = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
};

/** One signed-in browser of the user with a push subscription (its own session unless one is given). */
async function device(userId: string, opts: { sessionId?: string; mfaVerified?: boolean } = {}) {
  const sessionId =
    opts.sessionId ??
    (
      await db()
        .insert(sessions)
        .values({
          userId,
          token: `push_${newId()}`,
          expiresAt: new Date(Date.now() + 30 * 24 * HOUR),
          mfaVerified: opts.mfaVerified ?? false,
        })
        .returning({ id: sessions.id })
    )[0]?.id;
  if (!sessionId) throw new Error("no session");
  const id = newId();
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`;
  await db()
    .insert(pushSubscriptions)
    .values({ id, userId, sessionId, endpoint, ...keys() });
  return { id, sessionId, endpoint };
}

async function member(
  shopId: string,
  over: Partial<typeof memberships.$inferInsert> = {},
): Promise<string> {
  const user = await makeUser();
  await makeCustomerProfile(user.id);
  await makeMembership(user.id, shopId, { marketingOptIn: true, ...over });
  return user.id;
}

/** Every push job the outbox holds for these notifications (the payload exactly as the relay would hand it over). */
async function pushJobs(notificationIds: readonly string[]): Promise<PushJob[]> {
  const rows = await db()
    .select({ payload: outbox.payload, jobName: outbox.jobName })
    .from(outbox)
    .where(
      and(
        eq(outbox.queue, "notifications"),
        sql`${outbox.jobName} IN ('push', 'push-system')`,
        sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param([...notificationIds])}::text[]`,
      ),
    );
  return rows.map((r) => (r.payload as { data: PushJob }).data);
}

async function onlyJob(notificationIds: readonly string[]): Promise<PushJob> {
  const jobs = await pushJobs(notificationIds);
  expect(jobs).toHaveLength(1);
  const [job] = jobs;
  if (!job) throw new Error("no push job");
  return job;
}

const idsOf = async (where: SQL | undefined) =>
  (await db().select({ id: notifications.id }).from(notifications).where(where)).map((r) => r.id);

/** Runs the job at `now`; a parked job reports when it would run again. */
async function run(job: PushJob, now: Date, deps: { pageSize?: number } = {}) {
  try {
    const result = await deliverPush(job, null, {
      now: () => now,
      transport: fakePushTransport,
      origin: ORIGIN,
      ...deps,
    });
    return { ...result, deferredUntil: null as Date | null };
  } catch (err) {
    if (err instanceof JobDeferral) return { deferredUntil: err.until, sent: 0 };
    throw err;
  }
}

async function marketingNotice(
  shopId: string,
  userIds: string[],
  opts: { type?: MarketingType; offerId?: string } = {},
): Promise<{ job: PushJob; ids: string[] }> {
  const offerId = opts.offerId ?? (await makeOffer(shopId));
  const type = opts.type ?? "private_offer";
  const payload =
    type === "offer_reminder"
      ? { shopId, offerId, endsAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }
      : { shopId, offerId };
  await transaction(SYSTEM, (tx) =>
    notifyMarketing(SYSTEM, tx, userIds, { type, shopId, payload, adultsOnly: false }, NOON),
  );
  const ids = await idsOf(
    and(eq(notifications.shopId, shopId), sql`${notifications.payload}->>'offerId' = ${offerId}`),
  );
  return { job: await onlyJob(ids), ids };
}

async function transactionalNotice(
  shopId: string,
  userIds: string[],
  type: NotificationType = "request_approved",
): Promise<{ job: PushJob; ids: string[] }> {
  const payload = { ...sampleNotificationPayloads(shopId)[type] } as never;
  const ids = await transaction(SYSTEM, (tx) =>
    notify(SYSTEM, tx, userIds, { type, shopId, payload }),
  );
  return { job: await onlyJob(ids), ids };
}

const deliveriesOf = (notificationId: string) =>
  db().select().from(pushDeliveries).where(eq(pushDeliveries.notificationId, notificationId));
const pushedTo = (endpoint: string) =>
  fakePushSink.list().filter((p) => p.subscription.endpoint === endpoint);

describe("[P3-07] transactional push through the outbox (MUSTs 3, 10, 12)", () => {
  it("one job per notify() call; every live device gets the message once; a re-run sends nothing new", async () => {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const userId = await member(shop.id);
    const phones = [await device(userId), await device(userId), await device(userId)];
    const { job, ids } = await transactionalNotice(shop.id, [userId]);
    const [id] = ids;
    expect(job).toEqual({ notificationIds: ids, createdAt: expect.any(String) as string });
    // The job names ids only (MUST 5).
    expect(JSON.stringify(job)).not.toContain("fcm.googleapis.com");

    const first = await run(job, NOON);
    expect(first).toMatchObject({ sent: 3, gone: 0, failed: 0, dropped: 0, deferredUntil: null });
    for (const p of phones) {
      const [got] = pushedTo(p.endpoint);
      expect(got?.payload).toEqual({
        v: 1,
        id,
        title: "Points added",
        body: "Brew & Bloom added 120 gold.",
        path: `/shops/${shop.id}`,
      });
      expect(got?.options).toEqual({ ttl: 86_400, urgency: "normal", topic: pushTopic(id ?? "") });
    }
    expect((await deliveriesOf(id ?? "")).map((d) => d.status)).toEqual(["sent", "sent", "sent"]);

    // A re-run (a retried or replayed job) finds every delivery sent.
    expect(await run(job, new Date(NOON.getTime() + 10 * 60_000))).toMatchObject({ sent: 0 });
    expect(fakePushSink.list()).toHaveLength(3);
  });

  it("a muted shop: inbox row kept, no push; a shop-team notice follows its Settings switch (C-126)", async () => {
    const shop = await makeShop();
    const muted = await member(shop.id, { muted: true });
    const mutedPhone = await device(muted);
    const { job, ids } = await transactionalNotice(shop.id, [muted]);
    expect(await run(job, NOON)).toMatchObject({ sent: 0 });
    expect(pushedTo(mutedPhone.endpoint)).toEqual([]);
    expect(await deliveriesOf(ids[0] ?? "")).toEqual([]);
    expect(await idsOf(eq(notifications.id, ids[0] ?? ""))).toHaveLength(1);

    // Team notice: notify_requests off → inbox only; on → pushed.
    const staff = await makeUser();
    const staffPhone = await device(staff.id);
    await db().update(shops).set({ notifyRequests: false }).where(eq(shops.id, shop.id));
    const off = await transaction(SYSTEM, (tx) =>
      notify(SYSTEM, tx, [staff.id], {
        type: "request_reminder",
        shopId: shop.id,
        payload: sampleNotificationPayloads(shop.id).request_reminder,
      }),
    );
    expect(await run(await onlyJob(off), NOON)).toMatchObject({ sent: 0 });
    expect(await deliveriesOf(off[0] ?? "")).toEqual([]);
    expect(await idsOf(eq(notifications.id, off[0] ?? ""))).toHaveLength(1);
    await db().update(shops).set({ notifyRequests: true }).where(eq(shops.id, shop.id));
    const on = await transaction(SYSTEM, (tx) =>
      notify(SYSTEM, tx, [staff.id], {
        type: "request_reminder",
        shopId: shop.id,
        payload: sampleNotificationPayloads(shop.id).request_reminder,
      }),
    );
    expect(await run(await onlyJob(on), NOON)).toMatchObject({ sent: 1 });
    expect(pushedTo(staffPhone.endpoint)[0]?.payload).toMatchObject({
      title: "Request waiting",
      path: "/dashboard/requests",
    });
  });

  it("a tenant job pushes only what its producer may write (another shop's notice: nothing)", async () => {
    const shopA = await makeShop();
    const shopB = await makeShop();
    const userId = await member(shopB.id);
    await device(userId);
    const { job } = await transactionalNotice(shopB.id, [userId]);
    const owner = await makeUser();
    const foreign = mintShopScope({ userId: owner.id, shopId: shopA.id, role: "owner" });
    const res = await deliverPush(job, foreign, { now: () => NOON, transport: fakePushTransport });
    expect(res).toMatchObject({ notifications: 0, sent: 0 });
    expect(fakePushSink.list()).toEqual([]);
  });

  it("a marketing row naming another shop's offer or announcement is not pushed (P3-C close security L4)", async () => {
    const shopA = await makeShop();
    const shopB = await makeShop();
    const userId = await member(shopB.id);
    const phone = await device(userId);
    const foreignOffer = await makeOffer(shopA.id);
    const { job: offerJob } = await marketingNotice(shopB.id, [userId], {
      offerId: foreignOffer,
    });
    expect(await run(offerJob, NOON)).toMatchObject({ sent: 0 });

    const foreignAnnouncement = await sentAnnouncement(shopA.id);
    await transaction(SYSTEM, (tx) =>
      notifyMarketing(
        SYSTEM,
        tx,
        [userId],
        {
          type: "announcement",
          shopId: shopB.id,
          payload: {
            shopId: shopB.id,
            announcementId: foreignAnnouncement,
            title: "News",
            body: "Open late.",
          },
          adultsOnly: false,
        },
        NOON,
      ),
    );
    const ids = await idsOf(
      sql`${notifications.payload}->>'announcementId' = ${foreignAnnouncement}`,
    );
    expect(await run(await onlyJob(ids), NOON)).toMatchObject({ sent: 0 });
    expect(pushedTo(phone.endpoint)).toEqual([]);
  });
});

describe("[P5-14] a team account's session without its second factor gets no push", () => {
  const TEAM = [
    ["a shop owner", (userId: string, shopId: string) => makeStaff(shopId, userId, "owner")],
    ["a team member", (userId: string, shopId: string) => makeStaff(shopId, userId, "staff")],
    [
      "a member who left the team",
      (userId: string, shopId: string) => makeStaff(shopId, userId, "staff", { active: false }),
    ],
    ["an admin", (userId: string) => makeAdmin(userId, "support")],
    [
      "a removed admin",
      async (userId: string) => {
        await makeAdmin(userId, "support");
        await db()
          .update(adminMembers)
          .set({ active: false })
          .where(eq(adminMembers.userId, userId));
      },
    ],
  ] as const;

  it.each(TEAM)("%s: only the device whose session passed it", async (_who, join) => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await join(userId, shop.id);
    const passwordOnly = await device(userId);
    const verified = await device(userId, { mfaVerified: true });
    const { job } = await transactionalNotice(shop.id, [userId]);
    expect(await run(job, NOON)).toMatchObject({ sent: 1 });
    expect(pushedTo(passwordOnly.endpoint)).toEqual([]);
    expect(pushedTo(verified.endpoint)).toHaveLength(1);
  });

  it("a customer's device gets it as before, whatever the session's second factor", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phones = [await device(userId), await device(userId, { mfaVerified: true })];
    const { job } = await transactionalNotice(shop.id, [userId]);
    expect(await run(job, NOON)).toMatchObject({ sent: 2 });
    for (const p of phones) expect(pushedTo(p.endpoint)).toHaveLength(1);
  });

  it("an account with a password but no team row is a customer: it still gets push (decided 1 Jan)", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await db().insert(accounts).values({ userId, providerId: "credential", accountId: userId });
    const phone = await device(userId);
    const { job } = await transactionalNotice(shop.id, [userId]);
    expect(await run(job, NOON)).toMatchObject({ sent: 1 });
    expect(pushedTo(phone.endpoint)).toHaveLength(1);
  });

  it("asked again at the send and for the marketing cap: a waiting delivery isn't live, and no place is used", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await makeStaff(shop.id, userId, "staff");
    await device(userId, { mfaVerified: true });
    const secondFactor = (mfaVerified: boolean) =>
      db().update(sessions).set({ mfaVerified }).where(eq(sessions.userId, userId));
    const { ids } = await transactionalNotice(shop.id, [userId]);
    const notificationId = ids[0] ?? "";
    const cap = (id: string) =>
      transaction(SYSTEM, (tx) =>
        admitToPushCap(SYSTEM, tx, { userId, notificationId: id, shopId: shop.id, now: NOON }),
      );
    const live = async () =>
      (
        await pendingPushDeliveries(SYSTEM, {
          notificationIds: [notificationId],
          after: null,
          limit: 10,
          now: NOON,
        })
      ).map((d) => d.live);
    await transaction(SYSTEM, (tx) =>
      insertPushDeliveries(SYSTEM, tx, [{ notificationId, userId }], NOON),
    );
    expect(await live()).toEqual([true]);
    await secondFactor(false);
    expect(await live()).toEqual([false]);
    expect(await cap(newId())).toBe(false);
    await secondFactor(true);
    expect(await live()).toEqual([true]);
    expect(await cap(newId())).toBe(true);
  });
});

describe("[P3-07] consent at send time (MUST 9, C-140)", () => {
  it.each([
    [
      "muted after it was queued",
      async (u: string, s: string) => {
        await db()
          .update(memberships)
          .set({ muted: true })
          .where(and(eq(memberships.userId, u), eq(memberships.shopId, s)));
      },
    ],
    [
      "opted out after it was queued",
      async (u: string, s: string) => {
        await db().transaction(async (tx) => {
          const [m] = await tx
            .update(memberships)
            .set({ marketingOptIn: false })
            .where(and(eq(memberships.userId, u), eq(memberships.shopId, s)))
            .returning({ id: memberships.id });
          await tx.insert(marketingConsents).values({
            membershipId: m?.id ?? "",
            userId: u,
            shopId: s,
            optedIn: false,
            source: "settings",
            wordingVersion: "test",
            wordingHash: "0".repeat(64),
          });
        });
      },
    ],
    [
      "left the shop",
      async (u: string, s: string) => {
        await db()
          .update(memberships)
          .set({ leftAt: new Date() })
          .where(and(eq(memberships.userId, u), eq(memberships.shopId, s)));
      },
    ],
    [
      "category turned off",
      async (u: string) => {
        await setNotificationCategory(mintCustomerScope({ userId: u }), {
          category: "offers",
          enabled: false,
        });
      },
    ],
    [
      "the shop's plan restricted (C-140)",
      async (_u: string, s: string) => {
        await db()
          .update(shops)
          .set({ status: "restricted" })
          .where(eq(shops.id, s as ShopId));
      },
    ],
    [
      "the offer removed",
      async (_u: string, s: string) => {
        await db()
          .update(offers)
          .set({ status: "removed", removedAt: new Date(), removedReason: "test" })
          .where(eq(offers.shopId, s));
      },
    ],
  ])("marketing: %s → no push, no delivery row", async (_label, change) => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phone = await device(userId);
    const { job, ids } = await marketingNotice(shop.id, [userId]);
    await change(userId, shop.id);
    expect(await run(job, NOON)).toMatchObject({ sent: 0 });
    expect(pushedTo(phone.endpoint)).toEqual([]);
    expect(await deliveriesOf(ids[0] ?? "")).toEqual([]);
  });

  it("a member muting the shop while its fan-out runs is skipped from the next page on", async () => {
    const shop = await makeShop();
    const [a, b] = [await member(shop.id), await member(shop.id)];
    const phones = [await device(a), await device(b)];
    const { job } = await marketingNotice(shop.id, [a, b]);
    // The first send mutes the other member before the second page is read.
    let first: string | null = null;
    fakePushSink.respondWith(async (target) => {
      if (first === null) {
        first = target.endpoint;
        const other = phones.find((p) => p.endpoint !== target.endpoint);
        const otherUser = other === phones[0] ? a : b;
        await db()
          .update(memberships)
          .set({ muted: true })
          .where(and(eq(memberships.userId, otherUser), eq(memberships.shopId, shop.id)));
      }
      return { kind: "ok", status: 201 };
    });
    expect(await run(job, NOON, { pageSize: 1 })).toMatchObject({ sent: 1, dropped: 1 });
    expect(fakePushSink.list()).toHaveLength(1);
  });
});

describe("[P3-07] quiet hours 21:00–08:00 UK time, injected clock (MUST 11)", () => {
  const day = (iso: string) => new Date(iso);

  it.each([
    ["20:59:59 sends", "2026-12-07T20:59:59Z", null],
    ["21:00:00 waits for 08:00", "2026-12-07T21:00:00Z", "2026-12-08T08:00:00.000Z"],
    ["07:59:59 waits for 08:00", "2026-12-08T07:59:59Z", "2026-12-08T08:00:00.000Z"],
    ["08:00:00 sends", "2026-12-08T08:00:00Z", null],
    [
      "spring-forward eve 22:30 GMT → 08:00 BST",
      "2026-03-28T22:30:00Z",
      "2026-03-29T07:00:00.000Z",
    ],
    ["spring-forward day 07:00 UTC = 08:00 BST sends", "2026-03-29T07:00:00Z", null],
    ["fall-back eve 22:30 BST → 08:00 GMT", "2026-10-24T21:30:00Z", "2026-10-25T08:00:00.000Z"],
    ["fall-back day 07:59:59 GMT waits", "2026-10-25T07:59:59Z", "2026-10-25T08:00:00.000Z"],
  ])("%s", async (_label, iso, release) => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await device(userId);
    // The offer runs across the test instant.
    const at = day(iso);
    const offerId = await makeOffer(shop.id, {
      startsAt: new Date(at.getTime() - 48 * HOUR),
      endsAt: new Date(at.getTime() + 72 * HOUR),
    });
    const { job } = await marketingNotice(shop.id, [userId], { offerId });
    const res = await run(job, at);
    expect(res.deferredUntil?.toISOString() ?? null).toBe(release);
    expect(fakePushSink.list()).toHaveLength(release === null ? 1 : 0);
    if (release !== null) {
      // Released at 08:00: everything is checked again, then it goes (TTL no later than the next 21:00).
      expect(await run(job, new Date(release))).toMatchObject({ sent: 1, deferredUntil: null });
      expect(fakePushSink.list()[0]?.options.ttl).toBeLessThanOrEqual(13 * 3_600);
    }
  });

  it.each([
    // 21:00 UK time is 02:30 in India: before, a push at 01:00 there (19:30 UTC) rang phones.
    ["India 14:00 sends", "IN", "2026-12-08T08:30:00Z", null],
    ["India 01:00 waits for its 08:00", "IN", "2026-12-07T19:30:00Z", "2026-12-08T02:30:00.000Z"],
    ["India 08:00 sends (02:30 in the UK)", "IN", "2026-12-08T02:30:00Z", null],
    ["Riyadh 21:00 waits", "SA", "2026-12-07T18:00:00Z", "2026-12-08T05:00:00.000Z"],
    ["Karachi 20:59 sends", "PK", "2026-12-07T15:59:00Z", null],
  ] as const)(
    "[DI-03] the shop's own clock decides: %s; a transactional push never waits",
    async (_label, country, iso, release) => {
      const shop = await makeShop({ country });
      const userId = await member(shop.id);
      await device(userId);
      const at = day(iso);
      const offerId = await makeOffer(shop.id, {
        startsAt: new Date(at.getTime() - 48 * HOUR),
        endsAt: new Date(at.getTime() + 72 * HOUR),
      });
      const { job } = await marketingNotice(shop.id, [userId], { offerId });
      const res = await run(job, at);
      expect(res.deferredUntil?.toISOString() ?? null).toBe(release);
      expect(fakePushSink.list()).toHaveLength(release === null ? 1 : 0);
      if (release !== null)
        expect(await run(job, new Date(release))).toMatchObject({ sent: 1, deferredUntil: null });
      // Never held on a push service past the shop's next 21:00.
      expect(fakePushSink.list()[0]?.options.ttl).toBe(
        pushTtlSeconds({
          kind: "marketing",
          now: release === null ? at : new Date(release),
          contentEndsAt: null,
          country,
        }),
      );
      const t = await transactionalNotice(shop.id, [userId]);
      expect(await run(t.job, at)).toMatchObject({ sent: 1, deferredUntil: null });
    },
  );

  it("[DI-03] the shop's night falling mid fan-out parks the rest until its 08:00", async () => {
    const shop = await makeShop({ country: "IN" });
    const users = [await member(shop.id), await member(shop.id)];
    for (const u of users) await device(u);
    const before = day("2026-12-07T15:29:00Z"); // 20:59 in India
    const offerId = await makeOffer(shop.id, {
      startsAt: day("2026-12-05T10:00:00Z"),
      endsAt: day("2026-12-12T10:00:00Z"),
    });
    const { job } = await marketingNotice(shop.id, users, { offerId });
    let clock = before;
    fakePushSink.respondWith(() => {
      clock = day("2026-12-07T15:30:00Z");
      return { kind: "ok", status: 201 };
    });
    await expect(
      deliverPush(job, null, {
        now: () => clock,
        transport: fakePushTransport,
        origin: ORIGIN,
        pageSize: 1,
      }),
    ).rejects.toMatchObject({ until: day("2026-12-08T02:30:00Z") });
    expect(fakePushSink.list()).toHaveLength(1);
  });

  it("dropped at 08:00 when its offer ended overnight; transactional push never waits", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await device(userId);
    const night = day("2026-12-07T22:30:00Z");
    const offerId = await makeOffer(shop.id, {
      startsAt: day("2026-12-05T10:00:00Z"),
      endsAt: day("2026-12-08T06:00:00Z"),
    });
    const { job, ids } = await marketingNotice(shop.id, [userId], { offerId });
    expect((await run(job, night)).deferredUntil?.toISOString()).toBe("2026-12-08T08:00:00.000Z");
    expect(await run(job, day("2026-12-08T08:00:00Z"))).toMatchObject({ sent: 0 });
    expect(await deliveriesOf(ids[0] ?? "")).toEqual([]);

    const t = await transactionalNotice(shop.id, [userId]);
    expect(await run(t.job, night)).toMatchObject({ sent: 1, deferredUntil: null });
  });

  it("no push after sign-out, revocation, expiry or erasure while an 08:00 push is held (MUST 7)", async () => {
    const night = day("2026-12-07T22:30:00Z");
    const morning = day("2026-12-08T08:00:00Z");
    const cases: Array<[string, (userId: string, sessionId: string) => Promise<void>]> = [
      [
        "sign-out",
        async (_u, s) => {
          await db().delete(sessions).where(eq(sessions.id, s));
        },
      ],
      [
        "revoked from another device",
        async (u) => {
          await db().delete(sessions).where(eq(sessions.userId, u));
        },
      ],
      [
        "session expired",
        async (_u, s) => {
          await db()
            .update(sessions)
            .set({ expiresAt: new Date(morning.getTime() - 60_000) })
            .where(eq(sessions.id, s));
        },
      ],
      [
        "account erased",
        async (u) => {
          await db()
            .update(customerProfiles)
            .set({ erasedAt: new Date() })
            .where(eq(customerProfiles.userId, u));
        },
      ],
    ];
    for (const [label, change] of cases) {
      fakePushSink.reset();
      const shop = await makeShop();
      const userId = await member(shop.id);
      const phone = await device(userId);
      const offerId = await makeOffer(shop.id, {
        startsAt: day("2026-12-05T10:00:00Z"),
        endsAt: day("2026-12-10T10:00:00Z"),
      });
      const { job, ids } = await marketingNotice(shop.id, [userId], { offerId });
      expect((await run(job, night)).deferredUntil, label).not.toBeNull();
      await change(userId, phone.sessionId);
      expect(await run(job, morning), label).toMatchObject({ sent: 0 });
      expect(fakePushSink.list(), label).toEqual([]);
      expect(await deliveriesOf(ids[0] ?? ""), label).toEqual([]);
    }
  });
});

describe("[P3-07] cross-shop marketing cap: 5 per rolling 7 days (MUST 10)", () => {
  async function capAt(userId: string, count: number, now: Date) {
    for (let i = 0; i < count; i++)
      await db()
        .insert(marketingPushLedger)
        .values({
          userId,
          notificationId: newId(),
          sentAt: new Date(now.getTime() - (i + 1) * HOUR),
        });
  }

  it("two shops' jobs at once for a user at 4 → exactly one push (inbox kept for both)", async () => {
    const [s1, s2] = [await makeShop(), await makeShop()];
    const user = await makeUser();
    await makeCustomerProfile(user.id);
    await makeMembership(user.id, s1.id, { marketingOptIn: true });
    await makeMembership(user.id, s2.id, { marketingOptIn: true });
    await device(user.id);
    await capAt(user.id, 4, NOON);
    const a = await marketingNotice(s1.id, [user.id]);
    const b = await marketingNotice(s2.id, [user.id]);
    const [ra, rb] = await Promise.all([run(a.job, NOON), run(b.job, NOON)]);
    expect(ra.sent + rb.sent).toBe(1);
    expect(fakePushSink.list()).toHaveLength(1);
    expect(
      await db().select().from(marketingPushLedger).where(eq(marketingPushLedger.userId, user.id)),
    ).toHaveLength(5);
    expect(await idsOf(eq(notifications.userId, user.id))).toHaveLength(2);
  });

  it("3 devices count as 1; the 6th marketing push in 7 days is not pushed; older than 7 days don't count", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await Promise.all([device(userId), device(userId), device(userId)]);
    await capAt(userId, 3, NOON);
    await db()
      .insert(marketingPushLedger)
      .values({
        userId,
        notificationId: newId(),
        sentAt: new Date(NOON.getTime() - 8 * 24 * HOUR),
      });
    const fourth = await marketingNotice(shop.id, [userId]);
    expect(await run(fourth.job, NOON)).toMatchObject({ sent: 3 });
    const fifth = await marketingNotice(shop.id, [userId]);
    expect(await run(fifth.job, NOON)).toMatchObject({ sent: 3 });
    const sixth = await marketingNotice(shop.id, [userId]);
    expect(await run(sixth.job, NOON)).toMatchObject({ sent: 0, capped: 1 });
    expect(await deliveriesOf(sixth.ids[0] ?? "")).toEqual([]);
    expect(await idsOf(eq(notifications.id, sixth.ids[0] ?? ""))).toHaveLength(1);
    // A re-run of an admitted push doesn't count it again.
    expect(await run(fifth.job, NOON)).toMatchObject({ sent: 0, capped: 0 });
  });

  it("a user with no live device uses none of their cap", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const { job } = await marketingNotice(shop.id, [userId]);
    await run(job, NOON);
    expect(
      await db().select().from(marketingPushLedger).where(eq(marketingPushLedger.userId, userId)),
    ).toEqual([]);
  });
});

describe("[P3-07] push service answers (MUST 4)", () => {
  it("410 mid fan-out: that device is deleted, the batch carries on", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phones = [await device(userId), await device(userId), await device(userId)];
    const goneEndpoint = phones[1]?.endpoint;
    fakePushSink.respondWith((t) =>
      t.endpoint === goneEndpoint
        ? { kind: "status", status: 410, retryAfter: null }
        : { kind: "ok", status: 201 },
    );
    const { job } = await transactionalNotice(shop.id, [userId]);
    expect(await run(job, NOON, { pageSize: 1 })).toMatchObject({ sent: 2, gone: 1 });
    const left = await db()
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    expect(left.map((r) => r.id).sort()).toEqual([phones[0]?.id, phones[2]?.id].sort());
  });

  it("429 parks the job until Retry-After; 5xx gives up after 5 attempts; neither deletes", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phone = await device(userId);
    fakePushSink.respondWith(() => ({ kind: "status", status: 429, retryAfter: "120" }));
    const { job, ids } = await transactionalNotice(shop.id, [userId]);
    expect((await run(job, NOON)).deferredUntil).toEqual(new Date(NOON.getTime() + 120_000));
    expect(await deliveriesOf(ids[0] ?? "")).toMatchObject([{ status: "pending", attempts: 1 }]);

    fakePushSink.respondWith(() => ({ kind: "status", status: 503, retryAfter: null }));
    let at = new Date(NOON.getTime() + 120_000);
    for (let attempt = 2; attempt <= 5; attempt++) {
      const res = await run(job, at);
      at = res.deferredUntil ?? at;
    }
    expect(await deliveriesOf(ids[0] ?? "")).toMatchObject([{ status: "failed", attempts: 5 }]);
    expect(
      await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.id, phone.id)),
    ).toHaveLength(1);
    expect(alerts.calls).toEqual([]);
  });

  it.each([400, 403, 413, 301])(
    "%s: failed, device kept, no retry, one ops alert",
    async (status) => {
      const shop = await makeShop();
      const userId = await member(shop.id);
      const phones = [await device(userId), await device(userId)];
      fakePushSink.respondWith(() => ({ kind: "status", status, retryAfter: null }));
      const { job, ids } = await transactionalNotice(shop.id, [userId]);
      expect(await run(job, NOON)).toMatchObject({ failed: 2, deferredUntil: null });
      expect((await deliveriesOf(ids[0] ?? "")).map((d) => d.status)).toEqual(["failed", "failed"]);
      expect(
        await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)),
      ).toHaveLength(phones.length);
      expect(alerts.calls).toEqual([
        {
          event: "push.refused",
          detail: { notifications: 1, refused: { [`status ${String(status)}`]: 2 } },
        },
      ]);
      expect(JSON.stringify(alerts.calls)).not.toContain("fcm.googleapis.com");
    },
  );

  it("a crash mid fan-out: a re-run sends only what wasn't sent, once (lease, MUST 10)", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await device(userId);
    await device(userId);
    let sends = 0;
    fakePushSink.respondWith(() => {
      sends += 1;
      if (sends === 2) throw new Error("worker died");
      return { kind: "ok", status: 201 };
    });
    const { job, ids } = await transactionalNotice(shop.id, [userId]);
    await expect(run(job, NOON, { pageSize: 1 })).rejects.toThrow("worker died");
    const after = await deliveriesOf(ids[0] ?? "");
    expect(after.map((d) => d.status).sort()).toEqual(["pending", "sent"]);
    fakePushSink.respondWith(null);
    fakePushSink.reset();
    // Straight away the crashed attempt still holds its lease: nothing is sent twice; the job comes back after it.
    const soon = await run(job, new Date(NOON.getTime() + 1_000));
    expect(soon.deferredUntil?.getTime()).toBe(NOON.getTime() + PUSH_LEASE_MS);
    expect(fakePushSink.list()).toEqual([]);
    // After the lease: the one unsent delivery goes, once; then nothing more.
    expect(await run(job, new Date(NOON.getTime() + PUSH_LEASE_MS + 1_000))).toMatchObject({
      sent: 1,
    });
    expect(await run(job, new Date(NOON.getTime() + PUSH_LEASE_MS + 2_000))).toMatchObject({
      sent: 0,
    });
    expect(fakePushSink.list()).toHaveLength(1);
  });

  it("a crash after the 5th attempt's claim: the re-run marks it failed, the other devices get theirs, the job ends (review #1)", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    await device(userId);
    await device(userId);
    await device(userId);
    let sends = 0;
    fakePushSink.respondWith(() => {
      sends += 1;
      if (sends === 1) throw new Error("worker died");
      return { kind: "ok", status: 201 };
    });
    const { job, ids } = await transactionalNotice(shop.id, [userId]);
    await expect(run(job, NOON, { pageSize: 1 })).rejects.toThrow("worker died");
    // The crashed delivery had used its 5th attempt (four earlier 503s): pending, attempts 5, lease running.
    const [crashed] = (await deliveriesOf(ids[0] ?? "")).filter((d) => d.attempts === 1);
    if (!crashed) throw new Error("no crashed delivery");
    await db().update(pushDeliveries).set({ attempts: 5 }).where(eq(pushDeliveries.id, crashed.id));
    fakePushSink.respondWith(null);
    fakePushSink.reset();
    const res = await run(job, new Date(NOON.getTime() + PUSH_LEASE_MS + 1_000), { pageSize: 1 });
    expect(res).toMatchObject({ sent: 2, failed: 1, deferredUntil: null });
    const after = await deliveriesOf(ids[0] ?? "");
    expect(after.find((d) => d.id === crashed.id)).toMatchObject({
      status: "failed",
      attempts: 5,
      claimedUntil: null,
    });
    expect(after.filter((d) => d.status === "sent")).toHaveLength(2);
    expect(fakePushSink.list()).toHaveLength(2);
    expect(await run(job, new Date(NOON.getTime() + PUSH_LEASE_MS + 2_000))).toMatchObject({
      sent: 0,
      deferredUntil: null,
    });
  });

  it("a late settle after its lease ended doesn't overwrite the newer claim (review #2)", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phone = await device(userId);
    const { ids } = await transactionalNotice(shop.id, [userId]);
    const id = newId();
    await db()
      .insert(pushDeliveries)
      .values({ id, notificationId: ids[0] ?? "", subscriptionId: phone.id, userId });
    const lease = new Date(NOON.getTime() + PUSH_LEASE_MS);
    expect(await claimPushDelivery(SYSTEM, { id, attempts: 0, until: lease })).toBe(true);
    // The first attempt's lease ends; a second attempt claims.
    expect(
      await claimPushDelivery(SYSTEM, { id, attempts: 1, until: new Date(lease.getTime() + 1) }),
    ).toBe(true);
    // The slow first attempt settles now: no change.
    await settlePushDelivery(SYSTEM, { id, attempts: 1, status: "pending" });
    expect(await deliveriesOf(ids[0] ?? "")).toMatchObject([
      { status: "pending", attempts: 2, claimedUntil: new Date(lease.getTime() + 1) },
    ]);
    // The newer claim's settle is the one that counts.
    await settlePushDelivery(SYSTEM, { id, attempts: 2, status: "sent", sentAt: lease });
    expect(await deliveriesOf(ids[0] ?? "")).toMatchObject([
      { status: "sent", attempts: 2, claimedUntil: null },
    ]);
  });

  it("an exhausted delivery can't be claimed again (no CHECK violation)", async () => {
    const shop = await makeShop();
    const userId = await member(shop.id);
    const phone = await device(userId);
    const { ids } = await transactionalNotice(shop.id, [userId]);
    const id = newId();
    await db()
      .insert(pushDeliveries)
      .values({ id, notificationId: ids[0] ?? "", subscriptionId: phone.id, userId, attempts: 5 });
    expect(await claimPushDelivery(SYSTEM, { id, attempts: 5, until: NOON })).toBe(false);
  });
});

/** P3-08: an announcement that went out (its push is gated on the row), with the slot it held. */
async function sentAnnouncement(shopId: string): Promise<string> {
  const id = newId();
  const sendAt = new Date();
  await db().transaction(async (tx) => {
    await tx
      .insert(announcements)
      .values({ id, shopId, title: "News", body: "Open late.", sendAt });
    await tx
      .insert(shopNotices)
      .values({ shopId, kind: "announcement", refId: id, countsAt: sendAt });
    await tx
      .update(announcements)
      .set({ status: "sent", sentAt: sendAt })
      .where(eq(announcements.id, id));
  });
  return id;
}

describe("[P3-07] payload canary over every type (MUST 12)", () => {
  it("no name, email, phone or member ID in any push, whatever the type", async () => {
    const canary = {
      name: "Zebedee Canaryname",
      email: "zebedee.canary@test.moz.invalid",
      phone: "+447700900123",
    };
    const shop = await makeShop({ name: "Brew & Bloom" });
    const user = await makeUser({ email: canary.email, name: canary.name });
    const profile = await makeCustomerProfile(user.id, { fullName: canary.name });
    await setCustomerPhone(user.id, canary.phone);
    await makeMembership(user.id, shop.id, { marketingOptIn: true });
    await device(user.id);
    const samples = sampleNotificationPayloads(shop.id);
    const offerId = await makeOffer(shop.id);
    const announcementId = await sentAnnouncement(shop.id);
    const createdAt = new Date();
    const types = Object.keys(NOTIFICATION_TYPES) as NotificationType[];
    const rows = types.map((type) => {
      const def = NOTIFICATION_TYPES[type];
      const payload = { ...(samples[type] as Record<string, unknown>) };
      if ("offerId" in payload && def.category === "marketing") payload.offerId = offerId;
      if (type === "announcement") payload.announcementId = announcementId;
      return {
        id: newId(),
        userId: user.id,
        shopId: "shopId" in payload ? shop.id : null,
        type,
        category: def.category,
        payload,
        createdAt,
      };
    });
    await db().insert(notifications).values(rows);
    // Up to 100 per job, as notify() writes them.
    const job = { notificationIds: rows.map((r) => r.id), createdAt: createdAt.toISOString() };
    const res = await run(job, NOON);
    // More marketing types than the cross-shop cap (5 per 7 days): the rest are capped; with the ledger cleared, a
    // re-run sends only those, so every type is checked once.
    const marketing = rows.filter((r) => r.category === "marketing").length;
    const over = Math.max(0, marketing - 5);
    expect(res).toMatchObject({ sent: types.length - over, capped: over });
    await db().delete(marketingPushLedger).where(eq(marketingPushLedger.userId, user.id));
    const pushed = new Set(fakePushSink.list().map((p) => (p.payload as { id: string }).id));
    const capped = rows.filter((r) => !pushed.has(r.id)).map((r) => r.id);
    expect(await run({ ...job, notificationIds: capped }, NOON)).toMatchObject({ sent: over });
    const sent = fakePushSink.list();
    expect(sent).toHaveLength(types.length);
    expect(new Set(sent.map((p) => (p.payload as { id: string }).id))).toEqual(
      new Set(rows.map((r) => r.id)),
    );
    const all = JSON.stringify(sent.map((p) => p.payload));
    for (const secret of [
      canary.name,
      "Zebedee",
      canary.email,
      canary.phone,
      "7700900123",
      // An all-digit member ID could sit inside a random uuid by chance (KI-216); one with a letter can't.
      ...(/[A-Z]/.test(profile.memberId) ? [profile.memberId] : []),
    ])
      expect(all).not.toContain(secret);
    for (const p of sent)
      expect(Buffer.byteLength(JSON.stringify(p.payload), "utf8")).toBeLessThanOrEqual(
        PUSH_PAYLOAD_MAX_BYTES,
      );
  });
});

describe("[P3-07] birthday and win-back offers are 'rewards' (FOLLOWUPS 5 Dec)", () => {
  it("a suggestion's offer arrives as its own type, gated by the rewards category, not offers", async () => {
    const shop = await makeShop();
    const offersOff = await member(shop.id);
    const rewardsOff = await member(shop.id);
    await setNotificationCategory(mintCustomerScope({ userId: offersOff }), {
      category: "offers",
      enabled: false,
    });
    await setNotificationCategory(mintCustomerScope({ userId: rewardsOff }), {
      category: "rewards",
      enabled: false,
    });
    const sent: string[] = [];
    for (const [userId, kind] of [
      [offersOff, "birthday"],
      [rewardsOff, "winback"],
    ] as const) {
      const [m] = await db()
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.shopId, shop.id)));
      const offerId = await makeOffer(shop.id, { audience: "private" });
      await db()
        .insert(privateOfferTargets)
        .values({ offerId, shopId: shop.id, membershipId: m?.id ?? "" });
      await db()
        .insert(suggestions)
        .values({
          shopId: shop.id,
          membershipId: m?.id ?? "",
          kind,
          cycle: londonDate(new Date()),
          status: "sent",
          title: "A treat",
          description: "On us.",
          validDays: 7,
          offerId,
          decidedAt: new Date(),
          expiresAt: kind === "birthday" ? new Date(Date.now() + 86_400_000) : null,
        });
      await deliverPrivateOffer(SYSTEM, { offerId, shopId: shop.id });
      sent.push(
        ...(
          await db()
            .select({ type: notifications.type })
            .from(notifications)
            .where(and(eq(notifications.userId, userId), eq(notifications.shopId, shop.id)))
        ).map((r) => r.type),
      );
    }
    // "offers" off still gets the birthday offer; "rewards" off gets no win-back offer.
    expect(sent).toEqual(["birthday_offer"]);
  });
});

describe("[P3-12] the monthly recap push carries no offer (no content gate), only the rewards consent", () => {
  it("an opted-in member's device gets it; 'rewards' off → inbox row only, no push", async () => {
    const shop = await makeShop();
    const on = await member(shop.id);
    const rewardsOff = await member(shop.id);
    await setNotificationCategory(mintCustomerScope({ userId: rewardsOff }), {
      category: "rewards",
      enabled: false,
    });
    const phoneOn = await device(on);
    const phoneOff = await device(rewardsOff);
    await transaction(SYSTEM, (tx) =>
      notifyMarketing(
        SYSTEM,
        tx,
        [on, rewardsOff],
        {
          type: "monthly_recap",
          shopId: shop.id,
          payload: { shopId: shop.id, month: "2026-11" },
          adultsOnly: false,
        },
        NOON,
      ),
    );
    const ids = await idsOf(
      and(eq(notifications.shopId, shop.id), eq(notifications.type, "monthly_recap")),
    );
    expect(await run(await onlyJob(ids), NOON)).toMatchObject({ sent: 1 });
    expect(pushedTo(phoneOn.endpoint)).toHaveLength(1);
    expect(pushedTo(phoneOff.endpoint)).toEqual([]);
  });
});
