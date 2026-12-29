import { createECDH, randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { type HappyHours, happyHoursToStored, weekdayOf } from "@/lib/loyalty/happy-hour";
import { TEMPLATES } from "@/lib/loyalty/programme";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import { londonInstant } from "@/lib/time";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  happyHourNotices,
  loyaltyPrograms,
  memberships,
  notifications,
  outbox,
  pushSubscriptions,
  sessions,
  shopNotices,
  shops,
} from "@/server/db/schema";
import { fakePushSink, fakePushTransport } from "@/server/integrations/push";
import { JobDeferral } from "@/server/jobs/defer";
import { deliverPush, type PushJob } from "@/server/jobs/push-dispatch";
import { transaction } from "@/server/repos/_base";
import {
  planHappyHourNotices,
  runHappyHourNotices,
  sendHappyHourNotice,
} from "@/server/services/happy-hour-notices";
import {
  makeCustomerProfile,
  makeHappyHourNotice,
  makeMembership,
  makeProgramme,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P3-09] Happy-hour start notices (step C): the minute sweep takes one notice per run of a window, through the
 * shop's cap (P3-08: 2 per rolling 7 days, shared with announcements and offer notices) and the plan wall (C-140
 * `push-marketing`); it reaches the members who accept offers from the shop; a push held past the window's end is
 * dropped. The clock is injected: a Wednesday in June 2033 (BST), the programme in force since 1 Jan 2026.
 */

const SYSTEM = systemScope("happy hour notice tests");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DATE = "2033-06-15";
const DAY_OF = weekdayOf(DATE);
/** A London wall time on `DATE` as an instant. */
const uk = (hhmm: string, date = DATE): Date =>
  new Date(londonInstant(Date.parse(`${date}T${hhmm}:00Z`)));
const NOW = uk("15:30");
const STARTS = uk("15:00");
const ENDS = uk("17:00");

const hours = (over: Partial<HappyHours> = {}, start = "15:00", end = "17:00"): HappyHours => ({
  paused: false,
  notify: true,
  windows: [{ day: DAY_OF, start, end, percent: 200 }],
  ...over,
});

beforeEach(() => {
  fakePushSink.reset();
});
afterEach(() => {
  fakePushSink.reset();
});

async function shopWith(h: HappyHours = hours(), name?: string): Promise<string> {
  const shop = await makeShop(name ? { name } : {});
  await makeProgramme(shop.id, 1_000, { happyHours: h });
  return shop.id;
}

async function member(
  shopId: string,
  over: Parameters<typeof makeMembership>[2] = {},
): Promise<string> {
  const u = await makeUser();
  await makeCustomerProfile(u.id);
  await makeMembership(u.id, shopId, { marketingOptIn: true, ...over });
  return u.id;
}

const noticesOf = (shopId: string) =>
  db().select().from(happyHourNotices).where(eq(happyHourNotices.shopId, shopId));
const slotsOf = (shopId: string) =>
  db().select().from(shopNotices).where(eq(shopNotices.shopId, shopId));
const inboxOf = (noticeId: string) =>
  db()
    .select({ id: notifications.id, userId: notifications.userId, payload: notifications.payload })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, "happy_hour_started"),
        sql`${notifications.payload}->>'noticeId' = ${noticeId}`,
      ),
    );

describe("[P3-09] start notice: planning (one per run of a window)", () => {
  it("[P3-14] a window already noticed is skipped before the shop's notice lock (P3-D close review L5)", async () => {
    const shopId = await shopWith();
    await planHappyHourNotices(SYSTEM, NOW);
    expect(await noticesOf(shopId)).toHaveLength(1);
    // Another transaction holds the shop's notice lock: the next minute's plan must not wait on it for a window it
    // has already noticed.
    await db().transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`shop_notices:${shopId}`}, 0))`,
      );
      const outcome = await Promise.race([
        planHappyHourNotices(SYSTEM, new Date(NOW.getTime() + MIN)).then(() => "done"),
        new Promise((resolve) =>
          setTimeout(() => {
            resolve("waited on the lock");
          }, 3_000),
        ),
      ]);
      expect(outcome).toBe("done");
    });
    expect(await noticesOf(shopId)).toHaveLength(1);
  });

  it("a running window gets one `sending` notice with its slot counting now; a second sweep adds nothing", async () => {
    const shopId = await shopWith();
    await planHappyHourNotices(SYSTEM, NOW);
    const [n, ...more] = await noticesOf(shopId);
    expect(more).toHaveLength(0);
    expect(n).toMatchObject({
      status: "sending",
      skipReason: null,
      startsAt: STARTS,
      endsAt: ENDS,
      percent: 200,
      sendAt: NOW,
    });
    expect(await slotsOf(shopId)).toMatchObject([
      { kind: "happy_hour", refId: n?.id, countsAt: NOW },
    ]);
    // Late or repeated sweeps in the same window: still one notice and one slot.
    await planHappyHourNotices(SYSTEM, new Date(NOW.getTime() + 20 * MIN));
    expect(await noticesOf(shopId)).toHaveLength(1);
    expect(await slotsOf(shopId)).toHaveLength(1);
  });

  it("nothing before the start (14:59) or from the end (17:00:00)", async () => {
    const shopId = await shopWith();
    await planHappyHourNotices(SYSTEM, new Date(STARTS.getTime() - MIN));
    await planHappyHourNotices(SYSTEM, ENDS);
    expect(await noticesOf(shopId)).toHaveLength(0);
  });

  it("[P3-D close M3] a late sweep or a window saved mid-way: no notice and no slot from the window's half-way point", async () => {
    // 15:00–17:00: half-way is 16:00. "Happy hour started" with minutes left would spend one of the shop's 2-in-7-days
    // slots on nothing useful.
    const late = await shopWith();
    await planHappyHourNotices(SYSTEM, uk("16:00"));
    await planHappyHourNotices(SYSTEM, uk("16:55"));
    expect(await noticesOf(late)).toHaveLength(0);
    expect(await slotsOf(late)).toHaveLength(0);
    // Just before half-way it still goes out.
    const inTime = await shopWith();
    await planHappyHourNotices(SYSTEM, new Date(uk("16:00").getTime() - MIN));
    expect((await noticesOf(inTime)).map((n) => n.status)).toEqual(["sending"]);
    expect(await slotsOf(inTime)).toHaveLength(1);
  });

  it.each([
    ["paused", hours({ paused: true })],
    ["notice off", hours({ notify: false })],
    ["no windows", hours({ windows: [] })],
  ])("%s: no notice", async (_, h) => {
    const shopId = await shopWith(h);
    await planHappyHourNotices(SYSTEM, NOW);
    expect(await noticesOf(shopId)).toHaveLength(0);
  });

  it("the next week's run of the window is a new notice", async () => {
    const shopId = await shopWith();
    await planHappyHourNotices(SYSTEM, NOW);
    await planHappyHourNotices(SYSTEM, new Date(NOW.getTime() + 7 * DAY));
    expect((await noticesOf(shopId)).map((n) => n.status)).toEqual(["sending", "sending"]);
  });
});

describe("[P3-09] start notice: the shop's cap (P3-08) and the plan wall (C-140)", () => {
  it("a 3rd notice in 7 days is not sent: skipped (cap), no slot, audited, members get nothing; a week on it fits", async () => {
    const shopId = await shopWith();
    const userId = await member(shopId);
    await makeHappyHourNotice(shopId, new Date(NOW.getTime() - 2 * DAY));
    await makeHappyHourNotice(shopId, new Date(NOW.getTime() - DAY));
    await runHappyHourNotices(SYSTEM, NOW);
    const today = (await noticesOf(shopId)).find((n) => n.startsAt.getTime() === STARTS.getTime());
    expect(today).toMatchObject({ status: "skipped", skipReason: "cap", recipientCount: 0 });
    expect(await slotsOf(shopId)).toHaveLength(2);
    expect(await inboxOf(today?.id ?? "")).toHaveLength(0);
    const [audited] = await db()
      .select({ action: auditLogs.action, meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.entityId, shopId), eq(auditLogs.action, "happy_hour.notice_skipped")),
      );
    expect(audited?.meta).toEqual({ noticeId: today?.id, reason: "cap" });
    // A skipped notice stays skipped: the next minute doesn't retry it.
    await runHappyHourNotices(SYSTEM, new Date(NOW.getTime() + MIN));
    expect(await slotsOf(shopId)).toHaveLength(2);
    // The next Wednesday both earlier notices are over 7 days old: this one goes out.
    const nextWeek = new Date(NOW.getTime() + 7 * DAY);
    await runHappyHourNotices(SYSTEM, nextWeek);
    const later = (await noticesOf(shopId)).find((n) => n.sendAt.getTime() === nextWeek.getTime());
    expect(later).toMatchObject({ status: "sent", recipientCount: 1 });
    expect((await inboxOf(later?.id ?? "")).map((r) => r.userId)).toEqual([userId]);
  });

  it("restricted: skipped (plan), no slot, members get nothing", async () => {
    const shopId = await shopWith();
    await member(shopId);
    await db()
      .update(shops)
      .set({ status: "restricted" satisfies ShopStatus })
      .where(eq(shops.id, shopId as ShopId));
    await runHappyHourNotices(SYSTEM, NOW);
    const [n] = await noticesOf(shopId);
    expect(n).toMatchObject({ status: "skipped", skipReason: "plan" });
    expect(await slotsOf(shopId)).toHaveLength(0);
    expect(await inboxOf(n?.id ?? "")).toHaveLength(0);
  });

  it.each(["suspended", "closed"] satisfies ShopStatus[])(
    "%s: no notice at all",
    async (status) => {
      const shopId = await shopWith();
      await db()
        .update(shops)
        .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
        .where(eq(shops.id, shopId as ShopId));
      await runHappyHourNotices(SYSTEM, NOW);
      expect(await noticesOf(shopId)).toHaveLength(0);
    },
  );
});

describe("[P3-09] start notice: sending", () => {
  it("reaches only members who accept offers from the shop, with the multiplier and the end time", async () => {
    const shopId = await shopWith();
    const other = await shopWith(hours({ notify: false }));
    const yes = await member(shopId);
    await member(shopId, { marketingOptIn: false });
    await member(shopId, { muted: true });
    await member(other);
    const run = await runHappyHourNotices(SYSTEM, NOW);
    expect(run.planned).toBeGreaterThanOrEqual(1);
    const [n] = await noticesOf(shopId);
    expect(n).toMatchObject({ status: "sent", recipientCount: 1, sentAt: NOW });
    const rows = await inboxOf(n?.id ?? "");
    expect(rows.map((r) => r.userId)).toEqual([yes]);
    expect(rows[0]?.payload).toEqual({
      shopId,
      noticeId: n?.id,
      percent: 200,
      until: "17:00",
      endsAt: ENDS.toISOString(),
    });
  });

  it("a member who leaves or mutes before the send isn't reached", async () => {
    const shopId = await shopWith();
    const stays = await member(shopId);
    const mutes = await member(shopId);
    await planHappyHourNotices(SYSTEM, NOW);
    await db().update(memberships).set({ muted: true }).where(eq(memberships.userId, mutes));
    const [n] = await noticesOf(shopId);
    await sendHappyHourNotice(SYSTEM, n?.id ?? "", NOW);
    expect((await inboxOf(n?.id ?? "")).map((r) => r.userId)).toEqual([stays]);
  });

  it("a send that reaches the window's end stops: sent, nobody else told", async () => {
    const shopId = await shopWith();
    await member(shopId);
    await planHappyHourNotices(SYSTEM, NOW);
    const [n] = await noticesOf(shopId);
    expect(await sendHappyHourNotice(SYSTEM, n?.id ?? "", ENDS)).toEqual({
      status: "sent",
      recipients: 0,
    });
    expect(await noticesOf(shopId)).toMatchObject([{ status: "sent", recipientCount: 0 }]);
    expect(await inboxOf(n?.id ?? "")).toHaveLength(0);
  });

  it("a shop restricted after the notice was taken: the send stops (sent, nobody told)", async () => {
    const shopId = await shopWith();
    await member(shopId);
    await planHappyHourNotices(SYSTEM, NOW);
    await db()
      .update(shops)
      .set({ status: "restricted" })
      .where(eq(shops.id, shopId as ShopId));
    const [n] = await noticesOf(shopId);
    expect(await sendHappyHourNotice(SYSTEM, n?.id ?? "", NOW)).toEqual({
      status: "sent",
      recipients: 0,
    });
    // No page was walked: the cursor never moved.
    expect(await noticesOf(shopId)).toMatchObject([{ status: "sent", sendCursor: null }]);
    expect(await inboxOf(n?.id ?? "")).toHaveLength(0);
  });

  it("a skipped or unknown notice sends nothing", async () => {
    const shopId = await shopWith();
    await db()
      .update(shops)
      .set({ status: "restricted" })
      .where(eq(shops.id, shopId as ShopId));
    await planHappyHourNotices(SYSTEM, NOW);
    const [n] = await noticesOf(shopId);
    expect(await sendHappyHourNotice(SYSTEM, n?.id ?? "", NOW)).toEqual({
      status: "skipped",
      recipients: 0,
    });
    expect(await sendHappyHourNotice(SYSTEM, crypto.randomUUID(), NOW)).toEqual({
      status: "missing",
      recipients: 0,
    });
  });
});

describe("[P3-09] start notice: the push (P3-07's dispatcher)", () => {
  const keys = () => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
  };

  async function subscribe(userId: string): Promise<void> {
    const [session] = await db()
      .insert(sessions)
      .values({
        userId,
        token: `push_${crypto.randomUUID()}`,
        // Live on the test's clock (2033), not only today's.
        expiresAt: new Date(NOW.getTime() + 30 * DAY),
      })
      .returning({ id: sessions.id });
    await db()
      .insert(pushSubscriptions)
      .values({
        userId,
        sessionId: session?.id ?? "",
        endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(18).toString("base64url")}`,
        ...keys(),
      });
  }

  async function pushJobOf(noticeId: string): Promise<PushJob> {
    const ids = (await inboxOf(noticeId)).map((r) => r.id);
    const [row] = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "push-system"),
          sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param(ids)}::text[]`,
        ),
      );
    return (row?.payload as { data: PushJob }).data;
  }

  const deps = { transport: fakePushTransport, origin: "https://moz.test" };

  it("during the window it pushes the shop's happy hour, opening the shop", async () => {
    const shopId = await shopWith(hours(), "Brew & Bloom");
    const userId = await member(shopId);
    await subscribe(userId);
    await runHappyHourNotices(SYSTEM, NOW);
    const [n] = await noticesOf(shopId);
    const job = await pushJobOf(n?.id ?? "");
    expect(await deliverPush(job, null, { ...deps, now: () => NOW })).toMatchObject({ sent: 1 });
    const msg = fakePushSink.list()[0]?.payload as Record<string, string>;
    expect(msg.title).toMatch(/^Happy hour/);
    expect(msg.title).toContain("Brew & Bloom");
    expect(msg.body).toBe("2× gold until 5pm. Ask for your gold before it ends.");
    expect(msg.path).toBe(`/shops/${shopId}`);
  });

  it("held by quiet hours past the window's end, the push is dropped (the inbox row stays)", async () => {
    // 21:00–22:30; the notice goes at 21:10 (first half, P3-D close M3), inside quiet hours: held to 08:00, by then the
    // happy hour is over.
    const shopId = await shopWith(hours({}, "21:00", "22:30"));
    const userId = await member(shopId);
    await subscribe(userId);
    const night = uk("21:10");
    await runHappyHourNotices(SYSTEM, night);
    const [n] = await noticesOf(shopId);
    expect(n).toMatchObject({ status: "sent", recipientCount: 1 });
    const job = await pushJobOf(n?.id ?? "");
    await expect(deliverPush(job, null, { ...deps, now: () => night })).rejects.toBeInstanceOf(
      JobDeferral,
    );
    const morning = uk("08:00", "2033-06-16");
    expect(await deliverPush(job, null, { ...deps, now: () => morning })).toMatchObject({
      sent: 0,
      capped: 0,
    });
    expect(fakePushSink.list()).toHaveLength(0);
    expect(await inboxOf(n?.id ?? "")).toHaveLength(1);
  });
});

describe("[P3-09] start notice: database walls (migration 0106)", () => {
  const row = (shopId: string, over: Partial<typeof happyHourNotices.$inferInsert> = {}) => ({
    shopId,
    startsAt: STARTS,
    endsAt: ENDS,
    percent: 200,
    sendAt: NOW,
    status: "sending" as const,
    ...over,
    id: over.id ?? crypto.randomUUID(),
  });
  const causeOf = async (p: Promise<unknown>): Promise<string> => {
    const e = await p.then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).not.toBeNull();
    return String((e as Error & { cause?: unknown }).cause ?? e);
  };

  it("a `sending` notice without its slot is refused at commit", async () => {
    const shop = await makeShop();
    const cause = await causeOf(
      transaction(SYSTEM, (tx) => tx.insert(happyHourNotices).values(row(shop.id))),
    );
    expect(cause).toMatch(/holds a slot/);
    expect(await noticesOf(shop.id)).toHaveLength(0);
  });

  it("a happy-hour slot needs a `sending` notice counting at its send time", async () => {
    const shop = await makeShop();
    const skipped = row(shop.id, { status: "skipped", skipReason: "cap" });
    await db().insert(happyHourNotices).values(skipped);
    expect(
      await causeOf(
        db()
          .insert(shopNotices)
          .values({ shopId: shop.id, kind: "happy_hour", refId: skipped.id, countsAt: NOW }),
      ),
    ).toMatch(/counts at its send time/);
    expect(
      await causeOf(
        db().insert(shopNotices).values({
          shopId: shop.id,
          kind: "happy_hour",
          refId: crypto.randomUUID(),
          countsAt: NOW,
        }),
      ),
    ).toMatch(/counts at its send time/);
  });

  it("a notice that went out keeps its slot; a skipped one never starts sending; the window never moves", async () => {
    const shop = await makeShop();
    const id = await makeHappyHourNotice(shop.id, NOW);
    expect(
      await causeOf(
        transaction(SYSTEM, (tx) => tx.delete(shopNotices).where(eq(shopNotices.refId, id))),
      ),
    ).toMatch(/keeps its slot/);
    expect(
      await causeOf(
        db()
          .update(happyHourNotices)
          .set({ endsAt: new Date(ENDS.getTime() + HOUR) })
          .where(eq(happyHourNotices.id, id)),
      ),
    ).toMatch(/never change/);
    const skipped = row(shop.id, {
      startsAt: new Date(STARTS.getTime() + DAY),
      endsAt: new Date(ENDS.getTime() + DAY),
      sendAt: new Date(NOW.getTime() + DAY),
      status: "skipped",
      skipReason: "plan",
    });
    await db().insert(happyHourNotices).values(skipped);
    expect(
      await causeOf(
        db()
          .update(happyHourNotices)
          .set({ status: "sending", skipReason: null })
          .where(eq(happyHourNotices.id, skipped.id)),
      ),
    ).toMatch(/never change|not a step|does not change/);
  });
});

describe("[IC-3] start notice on the shop's own clock", () => {
  // 17:00–19:00 in Riyadh is 14:00–16:00 UTC: the same two hours as the UK shop's 15:00–17:00 (BST).
  const riyadh = (over: Partial<HappyHours> = {}): HappyHours =>
    hours({ clock: "SA", ...over }, "17:00", "19:00");
  const versionOf = (shopId: string, version: number, activeFrom: Date, h: HappyHours) =>
    db()
      .insert(loyaltyPrograms)
      .values({
        shopId,
        version,
        ...TEMPLATES.cafe.rules,
        happyHours: happyHoursToStored(h),
        activeFrom,
        rewardsFrom: activeFrom,
        createdBy: crypto.randomUUID(),
      });
  const untilTold = async (shopId: string): Promise<unknown[]> => {
    const [n] = await noticesOf(shopId);
    return (await inboxOf(n?.id ?? "")).map((r) => (r.payload as { until?: unknown }).until);
  };

  it("[IC-3] a clocked shop gets its notice once, with the end on its own clock", async () => {
    const shopId = await shopWith(riyadh());
    await member(shopId);
    await runHappyHourNotices(SYSTEM, NOW);
    await runHappyHourNotices(SYSTEM, new Date(NOW.getTime() + MIN));
    expect(await noticesOf(shopId)).toMatchObject([
      { status: "sent", recipientCount: 1, startsAt: STARTS, endsAt: ENDS },
    ]);
    expect(await slotsOf(shopId)).toHaveLength(1);
    expect(await untilTold(shopId)).toEqual(["19:00"]);
  });

  it.each([
    ["paused", riyadh({ paused: true })],
    ["notice off", riyadh({ notify: false })],
    ["the same digits as London's running window", hours({ clock: "SA" })],
  ])("[IC-3] %s: a clocked shop gets no notice", async (_, h) => {
    const shopId = await shopWith(h);
    await runHappyHourNotices(SYSTEM, NOW);
    expect(await noticesOf(shopId)).toHaveLength(0);
  });

  it("[IC-3] a clock saved while the notice goes out doesn't change the end it names (L6)", async () => {
    const shopId = await shopWith(riyadh());
    await member(shopId);
    await planHappyHourNotices(SYSTEM, NOW);
    await versionOf(shopId, 2, new Date(NOW.getTime() + 1_000), hours({}, "09:00", "10:00"));
    const [n] = await noticesOf(shopId);
    await sendHappyHourNotice(SYSTEM, n?.id ?? "", new Date(NOW.getTime() + MIN));
    expect(await untilTold(shopId)).toEqual(["19:00"]);
  });

  it("[IC-3] a window saved just after its own start names its end on the clock it was saved with", async () => {
    const shopId = await shopWith(hours({}, "09:00", "10:00")); // London hours when 17:00 struck in Riyadh
    await member(shopId);
    await versionOf(shopId, 2, new Date(STARTS.getTime() + MIN), riyadh());
    await runHappyHourNotices(SYSTEM, NOW);
    expect(await untilTold(shopId)).toEqual(["19:00"]);
  });
});
