import { createECDH, randomBytes } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANNOUNCEMENT_MESSAGES as M } from "@/lib/announcements";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import { londonInstant, londonWall } from "@/lib/time";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
  type ShopScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  announcements,
  auditLogs,
  marketingPushLedger,
  memberships,
  notifications,
  offerNotices,
  outbox,
  pushSubscriptions,
  sessions,
  shopNotices,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { fakePushSink, fakePushTransport } from "@/server/integrations/push";
import { JobDeferral } from "@/server/jobs/defer";
import { deliverPush, type PushJob } from "@/server/jobs/push-dispatch";
import { sendShopClosingNotices } from "@/server/notifications/shop-closing";
import { transaction } from "@/server/repos/_base";
import { insertHappyHourNotice } from "@/server/repos/happy-hour-notices";
import { insertOfferNotice } from "@/server/repos/offer-notices";
import {
  cancelAnnouncement,
  loadAnnouncements,
  type ScheduleInput,
  scheduleAnnouncement,
  sendAnnouncement,
  sendDueAnnouncements,
  sendShopAnnouncement,
  takeNoticeSlot,
} from "@/server/services/announcements";
import { setShopMarketing } from "@/server/services/membership";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import {
  makeAdmin,
  makeCustomerProfile,
  makeHappyHourNotice,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-08 step A: announcements and the shop's notice cap (PRODUCT §9, §14, §15; COMPLIANCE §3; C-141). Services and the
 * send job run here with injected clocks; push runs through P3-07's dispatcher with the fake transport.
 */
const SYSTEM = systemScope("announcement tests");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

beforeEach(() => {
  fakePushSink.reset();
});
afterEach(() => {
  fakePushSink.reset();
});

/** A test transaction's way out when the cap gives no slot (P3-09 happy-hour helper). */
class NoSlot extends Error {
  constructor(readonly slot: unknown) {
    super("no slot");
  }
}

async function owner(shopId: string, role: "owner" | "staff" = "owner"): Promise<ShopScope> {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
}

async function member(
  shopId: string,
  over: Parameters<typeof makeMembership>[2] = {},
  adult = false,
): Promise<string> {
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  await makeMembership(u.id, shopId, { marketingOptIn: true, ...over });
  return u.id;
}

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  title: "Live music on Friday",
  body: "Join us from 7pm for live jazz.",
  offerId: null,
  adultsOnly: false,
  when: { kind: "now" },
  ip: "203.0.113.9",
  ...over,
});

/** UK date and time of an instant (for "at" inputs built from a clock). */
function ukParts(at: Date): { day: string; time: string } {
  const wall = new Date(londonWall(at.getTime())).toISOString();
  return { day: wall.slice(0, 10), time: wall.slice(11, 16) };
}
const at = (when: Date): ScheduleInput["when"] => ({ kind: "at", ...ukParts(when) });

const schedule = (scope: ShopScope, over: Partial<ScheduleInput> = {}, now = new Date()) =>
  transaction(scope, (tx) => scheduleAnnouncement(scope, input(over), tx, now));
const cancel = (scope: ShopScope, announcementId: string, now = new Date()) =>
  transaction(scope, (tx) =>
    cancelAnnouncement(scope, { announcementId, ip: "203.0.113.9" }, tx, now),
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

const noticesOf = (announcementId: string) =>
  db()
    .select({ userId: notifications.userId, payload: notifications.payload })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, "announcement"),
        sql`${notifications.payload}->>'announcementId' = ${announcementId}`,
      ),
    );
const rowOf = async (id: string) =>
  (await db().select().from(announcements).where(eq(announcements.id, id)))[0];
const slotsOf = (shopId: string) =>
  db().select().from(shopNotices).where(eq(shopNotices.shopId, shopId));
const emailRows = async () =>
  (await db().select({ id: outbox.id }).from(outbox).where(eq(outbox.queue, "email"))).length;

describe("[P3-08] compose, schedule, send now", () => {
  it("send now: one row, one slot, an audit row and a send job; the job reaches only consenting members, push + inbox", async () => {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const scope = await owner(shop.id);
    const yes = await member(shop.id);
    const optedOut = await member(shop.id, { marketingOptIn: false });
    const muted = await member(shop.id, { muted: true });
    const left = await member(shop.id, { leftAt: new Date() });
    const offersOff = await member(shop.id);
    await setNotificationCategory(mintCustomerScope({ userId: offersOff }), {
      category: "offers",
      enabled: false,
    });
    const emailsBefore = await emailRows();

    const { announcementId } = await schedule(scope);
    expect(await rowOf(announcementId)).toMatchObject({ status: "scheduled", recipientCount: 0 });
    expect(await slotsOf(shop.id)).toMatchObject([{ kind: "announcement", refId: announcementId }]);
    const [job] = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.queue, "notifications"), eq(outbox.jobName, "announcement")))
      .orderBy(sql`${outbox.createdAt} DESC`)
      .limit(1);
    expect((job?.payload as { data: unknown }).data).toEqual({ announcementId });
    const [audited] = await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, announcementId));
    expect(audited).toEqual({ action: "announcement.scheduled" });

    expect(await sendShopAnnouncement(SYSTEM, { announcementId, shopId: shop.id })).toEqual({
      status: "sent",
      recipients: 1,
    });
    const got = await noticesOf(announcementId);
    expect(got.map((n) => n.userId)).toEqual([yes]);
    expect(got[0]?.payload).toEqual({
      shopId: shop.id,
      announcementId,
      title: "Live music on Friday",
      body: "Join us from 7pm for live jazz.",
    });
    for (const u of [optedOut, muted, left, offersOff])
      expect(got.some((n) => n.userId === u)).toBe(false);
    expect(await rowOf(announcementId)).toMatchObject({ status: "sent", recipientCount: 1 });
    // Push: one push-system job for the inbox rows; never email.
    const pushJobs = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "push-system"),
          sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param(
            (
              await db()
                .select({ id: notifications.id })
                .from(notifications)
                .where(sql`${notifications.payload}->>'announcementId' = ${announcementId}`)
            ).map((r) => r.id),
          )}::text[]`,
        ),
      );
    expect(pushJobs).toHaveLength(1);
    expect(await emailRows()).toBe(emailsBefore);
  });

  it("a send job from another shop's scope sends nothing (the job acts on its producer's shop)", async () => {
    const shop = await makeShop();
    const other = await makeShop();
    await member(shop.id);
    const { announcementId } = await schedule(await owner(shop.id));
    expect(await sendShopAnnouncement(SYSTEM, { announcementId, shopId: other.id })).toEqual({
      status: "missing",
      recipients: 0,
    });
    expect(await rowOf(announcementId)).toMatchObject({ status: "scheduled" });
  });

  it("only the owner composes or cancels (staff FORBIDDEN, even naming their own shop)", async () => {
    const shop = await makeShop();
    const staff = await owner(shop.id, "staff");
    expect((await appError(() => schedule(staff))).code).toBe("FORBIDDEN");
    const { announcementId } = await schedule(await owner(shop.id), {
      when: at(new Date(Date.now() + DAY)),
    });
    expect((await appError(() => cancel(staff, announcementId))).code).toBe("FORBIDDEN");
  });

  it("the database refuses what the service would: 61-char title, a non-owner insert, a send with no slot", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    await expect(schedule(scope, { title: "W".repeat(61) })).rejects.toThrow();
    // An announcement without its slot fails at commit (deferred check).
    await expect(
      transaction(scope, async (tx) => {
        await tx.insert(announcements).values({
          shopId: shop.id,
          createdBy: scope.userId,
          title: "t",
          body: "b",
          sendAt: new Date(Date.now() + DAY),
        });
      }),
    ).rejects.toThrow(/holds a slot/);
    const staff = await owner(shop.id, "staff");
    await expect(
      transaction(staff, async (tx) => {
        await tx.insert(announcements).values({
          shopId: shop.id,
          createdBy: staff.userId,
          title: "t",
          body: "b",
          sendAt: new Date(Date.now() + DAY),
        });
      }),
    ).rejects.toThrow();
  });
});

describe("[P3-08] the shop's cap: 2 notices per rolling 7 days", () => {
  it("a third is refused with when the next frees; the quota says 1 of 2 then 0 of 2", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const now = new Date();
    expect((await loadAnnouncements(scope, now)).quotaLabel).toBe("2 of 2 left");
    await schedule(scope, {}, now);
    const q1 = await loadAnnouncements(scope, now);
    expect(q1.quota.left).toBe(1);
    expect(q1.quota.freesAt?.getTime()).toBeGreaterThan(now.getTime() + 7 * DAY - MIN);
    expect(q1.quotaLabel).toMatch(/^1 of 2 left; next frees \d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/);
    await schedule(scope, {}, now);
    const err = await appError(() => schedule(scope, {}, now));
    expect(err.code).toBe("CONFLICT");
    expect(err.message).toMatch(/^You've used both notices for this week\. The next one frees on /);
    expect((await loadAnnouncements(scope, now)).quota.left).toBe(0);
    expect(await slotsOf(shop.id)).toHaveLength(2);
  });

  it("3 sends at once → exactly 2 succeed (one locked transaction per shop)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const results = await Promise.allSettled([schedule(scope), schedule(scope), schedule(scope)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: "CONFLICT" });
    expect(await slotsOf(shop.id)).toHaveLength(2);
    expect(
      await db().select().from(announcements).where(eq(announcements.shopId, shop.id)),
    ).toHaveLength(2);
  });

  it("offer notifications and happy-hour start notices count toward it (one ledger)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    // An offer's notification (step B): its notice row goes in with its slot.
    const offerId = await makeOffer(shop.id, { notify: true });
    const sendAt = new Date();
    const first = await transaction(scope, async (tx) => {
      await insertOfferNotice(scope, tx, { offerId, sendAt });
      return takeNoticeSlot(scope, tx, {
        shopId: shop.id,
        kind: "offer",
        refId: offerId,
        at: sendAt,
      });
    });
    expect(first).toEqual({ ok: true });
    expect((await loadAnnouncements(scope)).quota.left).toBe(1);
    // P3-09: a happy hour's slot needs its notice row, going out at the slot's time (migration 0106).
    const happyHour = (): Promise<unknown> =>
      transaction(SYSTEM, async (tx) => {
        const at = new Date();
        const refId = crypto.randomUUID();
        await insertHappyHourNotice(SYSTEM, tx, {
          id: refId,
          shopId: shop.id,
          startsAt: new Date(at.getTime() - MIN),
          endsAt: new Date(at.getTime() + HOUR),
          percent: 200,
          sendAt: at,
          status: "sending",
          skipReason: null,
        });
        const slot = await takeNoticeSlot(SYSTEM, tx, {
          shopId: shop.id,
          kind: "happy_hour",
          refId,
          at,
        });
        // No slot → no `sending` notice either (the deferred wall would refuse the commit): roll it back.
        if (!slot.ok) throw new NoSlot(slot);
        return slot;
      }).catch((e: unknown) => {
        if (e instanceof NoSlot) return e.slot;
        throw e;
      });
    expect(await happyHour()).toEqual({ ok: true });
    expect((await appError(() => schedule(scope))).code).toBe("CONFLICT");
    // P3-C close M3: a third notice of any kind gets no slot and learns when the first frees (the caller decides:
    // an announcement refuses, an offer publishes "not notified"); nothing is written.
    expect(await happyHour()).toEqual({
      ok: false,
      freesAt: new Date(sendAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    });
    expect(
      await db().select().from(shopNotices).where(eq(shopNotices.shopId, shop.id)),
    ).toHaveLength(2);
  });

  it("the database cap holds even for a writer that skips the service (2 parallel raw inserts → 1 of them refused)", async () => {
    const shop = await makeShop();
    const offer1 = await makeOffer(shop.id, { notify: true });
    const offer2 = await makeOffer(shop.id, { notify: true });
    await makeHappyHourNotice(shop.id);
    const raw = (refId: string) =>
      transaction(SYSTEM, async (tx) => {
        const countsAt = new Date();
        await tx.insert(offerNotices).values({ offerId: refId, shopId: shop.id, sendAt: countsAt });
        await tx.insert(shopNotices).values({ shopId: shop.id, kind: "offer", refId, countsAt });
      });
    const results = await Promise.allSettled([raw(offer1), raw(offer2)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    const cause = (refused.reason as Error & { cause?: unknown }).cause;
    expect(String(cause)).toMatch(/at most 2 notices/);
  });

  it("a scheduled one holds its slot from scheduling; cancelling frees it", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const now = new Date();
    const later = await schedule(scope, { when: at(new Date(now.getTime() + 3 * DAY)) }, now);
    await schedule(scope, {}, now);
    expect((await appError(() => schedule(scope, {}, now))).code).toBe("CONFLICT");
    expect(await cancel(scope, later.announcementId)).toEqual({ status: "cancelled" });
    expect(await rowOf(later.announcementId)).toMatchObject({ status: "cancelled" });
    expect((await loadAnnouncements(scope, now)).quota.left).toBe(1);
    await schedule(scope, {}, now);
  });

  it("a 3rd notice exactly 7 days after the 1st is allowed; a minute sooner is not", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const now = new Date();
    // Whole minutes (UK times are picked to the minute).
    const first = new Date(Math.ceil((now.getTime() + HOUR) / MIN) * MIN);
    await schedule(scope, { when: at(first) }, now);
    await schedule(scope, { when: at(new Date(first.getTime() + DAY)) }, now);
    const sooner = new Date(first.getTime() + 7 * DAY - MIN);
    expect((await appError(() => schedule(scope, { when: at(sooner) }, now))).code).toBe(
      "CONFLICT",
    );
    await schedule(scope, { when: at(new Date(first.getTime() + 7 * DAY)) }, now);
  });
});

describe("[P3-08] UK send times (injected clock, both DST change days)", () => {
  it("01:30 on the March change day is refused with a message; 01:30 in October is the first (BST)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const march = new Date("2027-03-20T12:00:00Z");
    const missing = await appError(() =>
      schedule(scope, { when: { kind: "at", day: "2027-03-28", time: "01:30" } }, march),
    );
    expect(missing).toMatchObject({
      code: "VALIDATION",
      message: M.missingHour("2027-03-28", "01:30"),
    });
    const october = new Date("2027-10-25T12:00:00Z");
    const { sendAt } = await schedule(
      scope,
      { when: { kind: "at", day: "2027-10-31", time: "01:30" } },
      october,
    );
    expect(sendAt.toISOString()).toBe("2027-10-31T00:30:00.000Z");
  });

  it("a time already past is refused; so is one more than 30 days ahead", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const now = new Date();
    expect(
      await appError(() => schedule(scope, { when: at(new Date(now.getTime() - 2 * MIN)) }, now)),
    ).toMatchObject({ code: "VALIDATION", message: M.past });
    expect(
      await appError(() => schedule(scope, { when: at(new Date(now.getTime() + 31 * DAY)) }, now)),
    ).toMatchObject({ code: "VALIDATION", message: M.tooFar });
  });
});

describe("[P3-08] the linked offer", () => {
  it("another shop's offer, an ended one, a scheduled one or a private one is refused", async () => {
    const shop = await makeShop();
    const other = await makeShop();
    const scope = await owner(shop.id);
    const now = Date.now();
    const cases = [
      await makeOffer(other.id),
      await makeOffer(shop.id, { startsAt: new Date(now - 3 * DAY), endsAt: new Date(now - HOUR) }),
      await makeOffer(shop.id, { startsAt: new Date(now + DAY), endsAt: new Date(now + 3 * DAY) }),
      await makeOffer(shop.id, { audience: "private" }),
    ];
    for (const offerId of cases)
      expect(await appError(() => schedule(scope, { offerId }))).toMatchObject({
        code: "VALIDATION",
        message: M.offerGone,
      });
    const live = await makeOffer(shop.id);
    await schedule(scope, { offerId: live });
  });

  it("a live link rides along; one that ended before the send goes without it", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const userId = await member(shop.id);
    const now = new Date();
    const live = await makeOffer(shop.id);
    const a = await schedule(scope, { offerId: live }, now);
    await sendAnnouncement(SYSTEM, a.announcementId, now);
    expect((await noticesOf(a.announcementId))[0]?.payload).toMatchObject({ offerId: live });

    const ending = await makeOffer(shop.id, { endsAt: new Date(now.getTime() + HOUR) });
    const sendAt = new Date(now.getTime() + 2 * HOUR);
    const b = await schedule(scope, { offerId: ending, when: at(sendAt) }, now);
    await sendAnnouncement(SYSTEM, b.announcementId, new Date(b.sendAt.getTime() + MIN));
    const [notice] = await noticesOf(b.announcementId);
    expect(notice?.userId).toBe(userId);
    expect(notice?.payload).not.toHaveProperty("offerId");
  });

  it("an 18+ offer's announcement reaches confirmed adults only", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const adult = await member(shop.id, {}, true);
    await member(shop.id, {}, false);
    const offerId = await makeOffer(shop.id, { ageRestricted: true });
    const { announcementId } = await schedule(scope, { offerId });
    await sendAnnouncement(SYSTEM, announcementId);
    expect((await noticesOf(announcementId)).map((n) => n.userId)).toEqual([adult]);
    const [row] = await db()
      .select({ adultsOnly: announcements.adultsOnly })
      .from(announcements)
      .where(eq(announcements.id, announcementId));
    expect(row?.adultsOnly).toBe(true); // stored, so history and a held push say so too
  });

  it("[P3-08] P3-C close S2: an announcement the owner marks 18+ only reaches confirmed adults only", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const adult = await member(shop.id, {}, true);
    await member(shop.id, {}, false);
    const { announcementId } = await schedule(scope, { adultsOnly: true });
    await sendAnnouncement(SYSTEM, announcementId);
    expect((await noticesOf(announcementId)).map((n) => n.userId)).toEqual([adult]);
    const everyone = await schedule(scope, { adultsOnly: false });
    await sendAnnouncement(SYSTEM, everyone.announcementId);
    expect(await noticesOf(everyone.announcementId)).toHaveLength(2);
  });

  it("[P3-08] P3-C close S2: the 18+ choice never changes after the insert (any role)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const { announcementId } = await schedule(scope, { adultsOnly: true });
    let code: string | undefined;
    try {
      await db()
        .update(announcements)
        .set({ adultsOnly: false })
        .where(eq(announcements.id, announcementId));
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      code = e.cause?.code ?? e.code;
    }
    expect(code).toBe("42501");
  });
});

describe("[P5-06] M1: an 18+ only send never tells the shop how many it reached", () => {
  it("the history the shop reads has no count for an 18+ only send (owner and staff); an everyone send keeps its count; another shop sees neither", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const staff = await owner(shop.id, "staff");
    await member(shop.id, {}, true);
    await member(shop.id, {}, false);
    const adults = await schedule(scope, { adultsOnly: true });
    await sendAnnouncement(SYSTEM, adults.announcementId);
    const everyone = await schedule(scope, { adultsOnly: false });
    await sendAnnouncement(SYSTEM, everyone.announcementId);
    expect(await rowOf(adults.announcementId)).toMatchObject({ status: "sent", recipientCount: 1 });

    for (const reader of [scope, staff]) {
      const { history } = await loadAnnouncements(reader);
      const byId = new Map(history.map((r) => [r.id, r]));
      expect(byId.get(adults.announcementId)).toMatchObject({
        status: "sent",
        recipientCount: null,
      });
      expect(byId.get(everyone.announcementId)).toMatchObject({
        status: "sent",
        recipientCount: 2,
      });
    }
    const other = await owner((await makeShop()).id);
    expect((await loadAnnouncements(other)).history).toEqual([]);
  });
});

describe("[P3-08] cancel", () => {
  it("cancel after it was sent is refused; cancelling twice is refused; another shop's id is not found", async () => {
    const shop = await makeShop();
    const other = await makeShop();
    const scope = await owner(shop.id);
    const sent = await schedule(scope);
    await sendAnnouncement(SYSTEM, sent.announcementId);
    expect(await appError(() => cancel(scope, sent.announcementId))).toMatchObject({
      code: "CONFLICT",
      message: M.alreadySent,
    });
    const later = await schedule(scope, { when: at(new Date(Date.now() + DAY)) });
    await cancel(scope, later.announcementId);
    // P3-C close QA Q5: a stale Cancel (a second tab) names what happened.
    expect(await appError(() => cancel(scope, later.announcementId))).toMatchObject({
      code: "CONFLICT",
      message: "This one was already cancelled.",
    });
    const otherOwner = await owner(other.id);
    expect((await appError(() => cancel(otherOwner, later.announcementId))).code).toBe("NOT_FOUND");
  });

  it("the owner can't free a slot without cancelling (RLS) or rewrite a sent announcement (guard)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const { announcementId } = await schedule(scope, { when: at(new Date(Date.now() + DAY)) });
    await transaction(scope, (tx) =>
      tx.delete(shopNotices).where(eq(shopNotices.refId, announcementId)),
    );
    expect(await slotsOf(shop.id)).toHaveLength(1);
    await expect(
      transaction(scope, (tx) =>
        tx
          .update(announcements)
          .set({ status: "sent" })
          .where(eq(announcements.id, announcementId)),
      ),
    ).rejects.toThrow();
  });
});

describe("[P3-09] P3-C close follow-ups (L10, L13)", () => {
  it("L13: once its send time has come it can't be cancelled, even before the sweep picks it up", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const { announcementId, sendAt } = await schedule(scope, {
      when: at(new Date(Date.now() + HOUR)),
    });
    const err = await appError(() => cancel(scope, announcementId, sendAt));
    expect(err).toMatchObject({ code: "CONFLICT", message: M.alreadySent });
    expect(await rowOf(announcementId)).toMatchObject({ status: "scheduled" });
    expect(await slotsOf(shop.id)).toHaveLength(1);
  });

  it("L10: a shop restricted mid-send stops at the next page (sent, nobody else told)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    await member(shop.id);
    const { announcementId, sendAt } = await schedule(scope, {
      when: at(new Date(Date.now() + HOUR)),
    });
    // As a send that has done its first pages: `sending`, then the plan wall comes down.
    await db()
      .update(announcements)
      .set({ status: "sending" })
      .where(eq(announcements.id, announcementId));
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    expect(await sendAnnouncement(SYSTEM, announcementId, sendAt)).toEqual({
      status: "sent",
      recipients: 0,
    });
    // No page was walked: the cursor never moved.
    expect(await rowOf(announcementId)).toMatchObject({
      status: "sent",
      recipientCount: 0,
      sendCursor: null,
    });
    expect(await noticesOf(announcementId)).toHaveLength(0);
  });
});

describe("[P3-08] plan states (C-141)", () => {
  it.each(["restricted", "suspended", "closed"] satisfies ShopStatus[])(
    "%s: compose refused (PLAN_RESTRICTED)",
    async (status) => {
      const shop = await makeShop();
      const scope = await owner(shop.id);
      await db()
        .update(shops)
        .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
        .where(eq(shops.id, shop.id));
      expect((await appError(() => schedule(scope))).code).toBe("PLAN_RESTRICTED");
      expect(await slotsOf(shop.id)).toHaveLength(0);
    },
  );

  it.each(["restricted", "closed"] satisfies ShopStatus[])(
    "%s between scheduling and send: not sent, slot freed, the owner told; members get nothing",
    async (status) => {
      const shop = await makeShop();
      const scope = await owner(shop.id);
      await member(shop.id);
      const { announcementId, sendAt } = await schedule(scope, {
        when: at(new Date(Date.now() + HOUR)),
      });
      await db()
        .update(shops)
        .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
        .where(eq(shops.id, shop.id));
      const r = await sendAnnouncement(SYSTEM, announcementId, new Date(sendAt.getTime() + MIN));
      expect(r).toEqual({ status: "not_sent", recipients: 0 });
      expect(await rowOf(announcementId)).toMatchObject({ status: "not_sent" });
      expect(await slotsOf(shop.id)).toHaveLength(0);
      expect(await noticesOf(announcementId)).toEqual([]);
      const told = await db()
        .select({ userId: notifications.userId })
        .from(notifications)
        .where(
          and(
            eq(notifications.type, "announcement_not_sent"),
            sql`${notifications.payload}->>'announcementId' = ${announcementId}`,
          ),
        );
      expect(told).toEqual([{ userId: scope.userId }]);
      // A re-run tells nobody twice.
      await sendAnnouncement(SYSTEM, announcementId, new Date(sendAt.getTime() + 2 * MIN));
      expect(
        await db()
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(
              eq(notifications.type, "announcement_not_sent"),
              sql`${notifications.payload}->>'announcementId' = ${announcementId}`,
            ),
          ),
      ).toHaveLength(1);
    },
  );

  it("closed: a member gets only the system's closure notice, never the scheduled announcement", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const userId = await member(shop.id);
    const { announcementId, sendAt } = await schedule(scope, {
      when: at(new Date(Date.now() + HOUR)),
    });
    await db()
      .update(shops)
      .set({ status: "closed", closedAt: new Date() })
      .where(eq(shops.id, shop.id));
    const adminUser = await makeUser();
    await makeAdmin(adminUser.id, "owner");
    const admin = mintAdminScope({ userId: adminUser.id, role: "owner" });
    expect(await sendShopClosingNotices({ shopId: shop.id }, admin)).toEqual({ sent: 1 });
    await sendDueAnnouncements(SYSTEM, new Date(sendAt.getTime() + MIN));
    expect(await rowOf(announcementId)).toMatchObject({ status: "not_sent" });
    expect(
      await db()
        .select({ type: notifications.type })
        .from(notifications)
        .where(eq(notifications.userId, userId)),
    ).toEqual([{ type: "shop_closing" }]);
    // No announcement row was written, so no push job exists for it (P3-C close L8: the old "push sink empty" check
    // proved nothing, as no dispatcher runs here; the inbox rows above are the proof).
  });
});

describe("[P3-08] the scheduled-send job (injected clock)", () => {
  it("fires once at its UK time: not a minute before, once at it, nothing after", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const userId = await member(shop.id);
    const now = new Date();
    const { announcementId, sendAt } = await schedule(
      scope,
      { when: at(new Date(now.getTime() + 2 * HOUR)) },
      now,
    );
    await sendDueAnnouncements(SYSTEM, new Date(sendAt.getTime() - MIN));
    expect(await rowOf(announcementId)).toMatchObject({ status: "scheduled" });
    const run = await sendDueAnnouncements(SYSTEM, sendAt);
    expect(run.sent).toBeGreaterThanOrEqual(1);
    expect(await rowOf(announcementId)).toMatchObject({ status: "sent", recipientCount: 1 });
    await sendDueAnnouncements(SYSTEM, new Date(sendAt.getTime() + MIN));
    expect((await noticesOf(announcementId)).map((n) => n.userId)).toEqual([userId]);
  });

  it("two workers at once → one send: 205 members, each gets it exactly once (pages of 100 behind the cursor)", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const members: string[] = [];
    for (let i = 0; i < 205; i++) members.push(await member(shop.id));
    const { announcementId } = await schedule(scope);
    const [a, b] = await Promise.all([
      sendAnnouncement(SYSTEM, announcementId),
      sendAnnouncement(SYSTEM, announcementId),
    ]);
    expect(a.recipients + b.recipients).toBe(205);
    const got = await noticesOf(announcementId);
    expect(got).toHaveLength(205);
    expect(new Set(got.map((n) => n.userId)).size).toBe(205);
    expect(await rowOf(announcementId)).toMatchObject({ status: "sent", recipientCount: 205 });
  });

  it("consent is checked at send time: opting out or muting after scheduling leaves you out", async () => {
    const shop = await makeShop();
    const scope = await owner(shop.id);
    const stays = await member(shop.id);
    const mutes = await member(shop.id);
    const optsOut = await member(shop.id);
    const now = new Date();
    const { announcementId, sendAt } = await schedule(
      scope,
      { when: at(new Date(now.getTime() + HOUR)) },
      now,
    );
    await db().update(memberships).set({ muted: true }).where(eq(memberships.userId, mutes));
    const optOut = mintCustomerScope({ userId: optsOut });
    await transaction(optOut, (tx) => setShopMarketing(optOut, shop.id, false, tx));
    await sendAnnouncement(SYSTEM, announcementId, sendAt);
    expect((await noticesOf(announcementId)).map((n) => n.userId)).toEqual([stays]);
  });
});

describe("[P3-08] push: quiet hours and the cross-shop cap (P3-07's dispatcher)", () => {
  const keys = () => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
  };

  /** One signed-in browser of the user with a push subscription. */
  async function subscribe(userId: string): Promise<void> {
    const [session] = await db()
      .insert(sessions)
      .values({
        userId,
        token: `push_${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 30 * DAY),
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

  /** The announcement's inbox rows and the one push job the outbox holds for them. */
  async function pushJobOf(announcementId: string): Promise<{ ids: string[]; job: PushJob }> {
    const ids = (
      await db()
        .select({ id: notifications.id })
        .from(notifications)
        .where(sql`${notifications.payload}->>'announcementId' = ${announcementId}`)
    ).map((r) => r.id);
    const [row] = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "push-system"),
          sql`${outbox.payload}->'data'->'notificationIds' ?| ${sql.param(ids)}::text[]`,
        ),
      );
    return { ids, job: (row?.payload as { data: PushJob }).data };
  }

  it("an announcement sent at 22:30 UK pushes at 08:00, not before, and counts toward the member's cap", async () => {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const scope = await owner(shop.id);
    const userId = await member(shop.id);
    await subscribe(userId);
    const { announcementId } = await schedule(scope);
    await sendAnnouncement(SYSTEM, announcementId);
    const { ids, job } = await pushJobOf(announcementId);
    const deps = { transport: fakePushTransport, origin: "https://moz.test" };
    const night = new Date("2026-12-07T22:30:00Z");
    const deferred = await deliverPush(job, null, { ...deps, now: () => night }).catch(
      (e: unknown) => e,
    );
    expect(deferred).toBeInstanceOf(JobDeferral);
    expect((deferred as JobDeferral).until.toISOString()).toBe("2026-12-08T08:00:00.000Z");
    expect(fakePushSink.list()).toHaveLength(0);
    const morning = new Date("2026-12-08T08:00:00Z");
    expect(await deliverPush(job, null, { ...deps, now: () => morning })).toMatchObject({
      sent: 1,
    });
    const [pushed] = fakePushSink.list();
    const msg = pushed?.payload as Record<string, string>;
    expect(msg).toMatchObject({
      title: "Live music on Friday",
      body: "Brew & Bloom: Join us from 7pm for live jazz.",
      path: `/shops/${shop.id}`,
    });
    const capRows = await db()
      .select()
      .from(marketingPushLedger)
      .where(
        and(
          eq(marketingPushLedger.userId, userId),
          inArray(marketingPushLedger.notificationId, ids),
        ),
      );
    expect(capRows).toHaveLength(1);
  });

  it("held to 08:00, its push drops the link when the linked offer ended overnight (opens the shop instead)", async () => {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const scope = await owner(shop.id);
    const userId = await member(shop.id);
    await subscribe(userId);
    // Tomorrow 22:30 UK the push is held; the offer ends at 00:30; it is released at 08:00 the day after.
    const tomorrow = londonWall(Date.now() + DAY);
    const day = new Date(tomorrow).toISOString().slice(0, 10);
    const night = new Date(londonInstant(Date.parse(`${day}T22:30:00Z`)));
    const morning = new Date(londonInstant(Date.parse(`${day}T08:00:00Z`)) + DAY);
    const offerId = await makeOffer(shop.id, {
      startsAt: new Date(Date.now() - HOUR),
      endsAt: new Date(night.getTime() + 2 * HOUR),
    });
    const { announcementId } = await schedule(scope, { offerId });
    await sendAnnouncement(SYSTEM, announcementId);
    const { job } = await pushJobOf(announcementId);
    const deps = { transport: fakePushTransport, origin: "https://moz.test" };
    await expect(deliverPush(job, null, { ...deps, now: () => night })).rejects.toBeInstanceOf(
      JobDeferral,
    );
    expect(await deliverPush(job, null, { ...deps, now: () => morning })).toMatchObject({
      sent: 1,
    });
    const msg = fakePushSink.list()[0]?.payload as Record<string, string>;
    expect(msg.path).toBe(`/shops/${shop.id}`);
    // Still live at the release: the push opens the offer.
    fakePushSink.reset();
    const live = await makeOffer(shop.id, {
      startsAt: new Date(Date.now() - HOUR),
      endsAt: new Date(morning.getTime() + DAY),
    });
    const second = await schedule(scope, { offerId: live });
    await sendAnnouncement(SYSTEM, second.announcementId);
    const again = await pushJobOf(second.announcementId);
    expect(await deliverPush(again.job, null, { ...deps, now: () => morning })).toMatchObject({
      sent: 1,
    });
    expect((fakePushSink.list()[0]?.payload as Record<string, string>).path).toBe(
      `/offers/${live}`,
    );
  });
});
