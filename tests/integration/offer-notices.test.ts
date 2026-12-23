import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { OFFER_NOTICE_MESSAGES } from "@/lib/announcements";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import { addLondonDays } from "@/lib/time";
import {
  mintCustomerScope,
  mintShopScope,
  systemScope,
  type ShopScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  announcements,
  auditLogs,
  notifications,
  offerNotices,
  outbox,
  shopNotices,
  shops,
  uploads,
  users,
} from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { insertAnnouncement } from "@/server/repos/announcements";
import { insertHappyHourNotice } from "@/server/repos/happy-hour-notices";
import { insertOfferNotice } from "@/server/repos/offer-notices";
import {
  loadAnnouncements,
  scheduleAnnouncement,
  takeNoticeSlot,
} from "@/server/services/announcements";
import { setNotificationCategory } from "@/server/services/notification-preferences";
import {
  sendDueOfferNotices,
  sendOfferNotice,
  sendShopOfferNotice,
} from "@/server/services/offer-notices";
import {
  createOffer,
  endOfferEarly,
  loadOfferEditor,
  type OfferInput,
  publishOffer,
  updateOffer,
} from "@/server/services/offers";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-08 step B: an offer's `notify` choice (P3-04) goes through the shop's notice cap (PRODUCT §9, §14; COMPLIANCE §3;
 * DECISIONS 6 Dec "P3-08 step B"). Services and the send job run with injected clocks; the database walls on their own.
 */

const SYSTEM = systemScope("offer notice tests");
const IP = "203.0.113.9";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** A UK daytime minute (no quiet-hours effect on inbox rows; minute precision as the forms). */
const T = new Date(Math.floor(Date.now() / MIN) * MIN);

type Team = { shopId: ShopId; owner: ShopScope; staff: ShopScope };

async function team(opts: { staffCanManage?: boolean } = {}): Promise<Team> {
  const shop = await makeShop({ name: "Brew & Bloom" });
  const o = await makeUser();
  const s = await makeUser();
  await makeStaff(shop.id, o.id, "owner");
  await makeStaff(shop.id, s.id, "staff", { canManageOffers: opts.staffCanManage ?? false });
  return {
    shopId: shop.id,
    owner: mintShopScope({ userId: o.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: s.id, shopId: shop.id, role: "staff" }),
  };
}

async function banner(scope: ShopScope): Promise<string> {
  const id = newId();
  const at = new Date(Date.now() - MIN);
  await db()
    .insert(uploads)
    .values({
      id,
      shopId: scope.shopId,
      requestedBy: scope.userId,
      purpose: "offer_banner",
      contentType: "image/png",
      size: 1_000,
      status: "ready",
      expiresAt: new Date(at.getTime() - MIN),
      etag: '"e"',
      submittedAt: at,
      processedAt: at,
      variants: [{ format: "webp", width: 1280, height: 720, key: `public/shops/${id}/b.webp` }],
    });
  return id;
}

const fields = (over: Partial<OfferInput> = {}): OfferInput => ({
  title: "Free cookie with any coffee",
  description: "Any hot drink, all week.",
  terms: null,
  bannerUploadId: null,
  startsAt: "now",
  endsAt: addLondonDays(T, 7),
  audience: "all",
  audienceSegment: null,
  ageRestricted: false,
  claimsPerCustomer: 1,
  stockLimit: null,
  notify: true,
  ...over,
});

async function publish(
  scope: ShopScope,
  over: Partial<OfferInput> & { kind?: "shop" | "daily_drop"; publish?: boolean } = {},
  now: Date = T,
) {
  const bannerUploadId = await banner(scope);
  const r = await transaction(scope, (tx) =>
    createOffer(
      scope,
      {
        ...fields({ bannerUploadId, ...over }),
        kind: over.kind ?? "shop",
        publish: over.publish ?? true,
        ip: IP,
      },
      tx,
      now,
    ),
  );
  return { ...r, bannerUploadId };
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

const noticeOf = async (offerId: string) =>
  (await db().select().from(offerNotices).where(eq(offerNotices.offerId, offerId)))[0] ?? null;

const slotsOf = (shopId: string) =>
  db()
    .select({ kind: shopNotices.kind, refId: shopNotices.refId, countsAt: shopNotices.countsAt })
    .from(shopNotices)
    .where(eq(shopNotices.shopId, shopId));

const recipientsOf = async (offerId: string) =>
  (
    await db()
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(
        and(
          eq(notifications.type, "offer_new"),
          sql`${notifications.payload}->>'offerId' = ${offerId}`,
        ),
      )
  )
    .map((r) => r.userId)
    .sort();

const jobsFor = (offerId: string) =>
  db()
    .select({ jobName: outbox.jobName })
    .from(outbox)
    .where(
      and(eq(outbox.jobName, "offer_new"), sql`${outbox.payload}->'data'->>'offerId' = ${offerId}`),
    );

const announce = (scope: ShopScope, now: Date = T) =>
  transaction(scope, (tx) =>
    scheduleAnnouncement(
      scope,
      {
        title: "News",
        body: "Open late.",
        offerId: null,
        adultsOnly: false,
        when: { kind: "now" },
        ip: IP,
      },
      tx,
      now,
    ),
  );

/**
 * An announcement whose send time `at` has passed, with its slot (owner connection: one transaction for the deferred
 * checks; left scheduled, as the cap counts slots and the ledger only takes a scheduled one).
 */
async function sentAnnouncement(shopId: string, at: Date): Promise<void> {
  const id = newId();
  await db().transaction(async (tx) => {
    await tx.insert(announcements).values({
      id,
      shopId,
      title: "News",
      body: "Open late.",
      sendAt: at,
    });
    await tx.insert(shopNotices).values({ shopId, kind: "announcement", refId: id, countsAt: at });
  });
}

async function errorOf(
  run: () => Promise<unknown>,
): Promise<{ code?: string | undefined; message?: string | undefined }> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return { code: err.code, message: err.message };
    const e = err as {
      cause?: { code?: string; message?: string };
      code?: string;
      message?: string;
    };
    return { code: e.cause?.code ?? e.code, message: e.cause?.message ?? e.message };
  }
  return {};
}

describe("[P3-08] an offer's notification at publish (P3-04 notify)", () => {
  it("publishing with notify takes a slot at once and sends to opted-in, unmuted members with offers on; no email", async () => {
    const t = await team();
    const yes = await member(t.shopId);
    const optedOut = await member(t.shopId, { marketingOptIn: false });
    const muted = await member(t.shopId, { muted: true });
    const offersOff = await member(t.shopId);
    await setNotificationCategory(mintCustomerScope({ userId: offersOff }), {
      category: "offers",
      enabled: false,
    });
    const left = await member(t.shopId, { leftAt: new Date(T.getTime() - DAY) });

    const r = await publish(t.owner);
    expect(r).toMatchObject({ status: "live", notice: { notice: "scheduled", sendAt: T } });
    expect(await slotsOf(t.shopId)).toEqual([{ kind: "offer", refId: r.offerId, countsAt: T }]);
    expect(await jobsFor(r.offerId)).toHaveLength(1);

    // The job (producer: this shop) sends it; consent is read now, at the send.
    expect(await sendShopOfferNotice(SYSTEM, { offerId: r.offerId, shopId: t.shopId }, T)).toEqual({
      status: "sent",
      recipients: 1,
    });
    const got = await recipientsOf(r.offerId);
    expect(got).toEqual([yes]);
    for (const out of [optedOut, muted, offersOff, left]) expect(got).not.toContain(out);
    expect(await noticeOf(r.offerId)).toMatchObject({
      status: "sent",
      recipientCount: 1,
      sentAt: T,
    });
    // A re-run (the sweep, a retried job) sends nothing more.
    expect(await sendOfferNotice(SYSTEM, r.offerId, new Date(T.getTime() + MIN))).toEqual({
      status: "sent",
      recipients: 0,
    });
    const emails = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(and(eq(outbox.queue, "email"), sql`${outbox.payload}::text LIKE ${`%${r.offerId}%`}`));
    expect(emails).toEqual([]);
    const [audit] = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "offer.create"), eq(auditLogs.entityId, r.offerId)));
    expect(audit?.meta).toMatchObject({ notice: "scheduled" });
  });

  it("the whole pipe: a public offer reaches an opted-in member's inbox with one push job; nobody else's", async () => {
    const t = await team();
    const yes = await member(t.shopId);
    const no = await member(t.shopId, { marketingOptIn: false });
    const muted = await member(t.shopId, { muted: true });
    const r = await publish(t.owner);
    expect(r.notice).toEqual({ notice: "scheduled", sendAt: T });
    expect(await jobsFor(r.offerId)).toHaveLength(1);
    // What the worker does with that job (handlers.ts).
    expect(
      await sendShopOfferNotice(SYSTEM, { offerId: r.offerId, shopId: t.shopId }, T),
    ).toMatchObject({ status: "sent", recipients: 1 });
    const inbox = await db()
      .select({ id: notifications.id, userId: notifications.userId, type: notifications.type })
      .from(notifications)
      .where(eq(notifications.shopId, t.shopId));
    expect(inbox).toMatchObject([{ userId: yes, type: "offer_new" }]);
    for (const u of [no, muted]) expect(inbox.map((n) => n.userId)).not.toContain(u);
    const pushes = await db()
      .select({ payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.jobName, "push-system"),
          sql`${outbox.payload}->'data'->'notificationIds' ? ${inbox[0]?.id ?? ""}`,
        ),
      );
    expect(pushes).toHaveLength(1);
  });

  it("a notice nobody accepts reads as one few accept; an 18+ one names no count", async () => {
    const t = await team();
    await member(t.shopId, { marketingOptIn: false });
    const r = await publish(t.owner);
    await sendOfferNotice(SYSTEM, r.offerId, T);
    expect((await loadOfferEditor(t.owner, r.offerId, T)).noticeLine).toMatch(
      /^Sent on .* fewer than 5 so far\./,
    );
    const adults = await publish(t.owner, { ageRestricted: true });
    await sendOfferNotice(SYSTEM, adults.offerId, T);
    expect((await loadOfferEditor(t.owner, adults.offerId, T)).noticeLine).toMatch(
      /^Members were told on /,
    );
  });

  it("another shop's job can't send this shop's offer notice", async () => {
    const t = await team();
    await member(t.shopId);
    const other = await makeShop();
    const r = await publish(t.owner);
    expect(await sendShopOfferNotice(SYSTEM, { offerId: r.offerId, shopId: other.id }, T)).toEqual({
      status: "missing",
      recipients: 0,
    });
    expect(await noticeOf(r.offerId)).toMatchObject({ status: "scheduled" });
  });

  it("without notify, or as a draft, nothing is taken; publishing the draft later takes it then", async () => {
    const t = await team();
    const quiet = await publish(t.owner, { notify: false });
    expect(quiet.notice).toBeUndefined();
    const draft = await publish(t.owner, { publish: false });
    expect(draft).toMatchObject({ status: "draft" });
    expect(await slotsOf(t.shopId)).toEqual([]);
    const later = new Date(T.getTime() + HOUR);
    const live = await transaction(t.owner, (tx) =>
      publishOffer(t.owner, { offerId: draft.offerId, ip: IP }, tx, later),
    );
    expect(live.notice).toEqual({ notice: "scheduled", sendAt: later });
    expect(await slotsOf(t.shopId)).toEqual([
      { kind: "offer", refId: draft.offerId, countsAt: later },
    ]);
  });

  it("a Daily Drop with notify goes at its publish", async () => {
    const t = await team();
    const r = await publish(t.owner, { kind: "daily_drop" });
    expect(r.notice).toEqual({ notice: "scheduled", sendAt: T });
  });

  it("staff allowed to manage offers can publish with notify; the slot counts for the shop", async () => {
    const t = await team({ staffCanManage: true });
    const r = await publish(t.staff);
    expect(r.notice).toMatchObject({ notice: "scheduled" });
    expect(await slotsOf(t.shopId)).toHaveLength(1);
  });

  it("a live offer keeps its notify choice: an edit can't turn it on or off", async () => {
    const t = await team();
    const r = await publish(t.owner, { notify: false });
    await transaction(t.owner, (tx) =>
      updateOffer(
        t.owner,
        {
          ...fields({ notify: true, bannerUploadId: r.bannerUploadId }),
          offerId: r.offerId,
          ip: IP,
        },
        tx,
        T,
      ),
    );
    const [row] = await db().execute<{ notify: boolean }>(
      sql`SELECT notify FROM offers WHERE id = ${r.offerId}::uuid`,
    );
    expect(row?.notify).toBe(false);
    expect(await slotsOf(t.shopId)).toEqual([]);
  });
});

describe("[P3-08] the offer editor says what happened to the notification", () => {
  it("a draft: nothing; sent: who was told; not asked: nothing; cap full: not told", async () => {
    const t = await team();
    await member(t.shopId);
    const draft = await publish(t.owner, { publish: false });
    expect((await loadOfferEditor(t.owner, draft.offerId, T)).noticeLine).toBeNull();
    const sent = await publish(t.owner);
    await sendOfferNotice(SYSTEM, sent.offerId, T);
    expect((await loadOfferEditor(t.owner, sent.offerId, T)).noticeLine).toMatch(
      /^Sent on .* fewer than 5 so far\./,
    );
    const quiet = await publish(t.owner, { notify: false });
    expect((await loadOfferEditor(t.owner, quiet.offerId, T)).noticeLine).toBeNull();
    await publish(t.owner);
    const full = await publish(t.owner);
    expect((await loadOfferEditor(t.staff, full.offerId, T)).noticeLine).toMatch(/weren't told/);
  });

  it("[P5-06] M1: an 18+ offer's sent notice names no member count (owner and staff)", async () => {
    const t = await team();
    await member(t.shopId, {}, true);
    await member(t.shopId, {}, false);
    const adults = await publish(t.owner, { ageRestricted: true });
    await sendOfferNotice(SYSTEM, adults.offerId, T);
    expect(await noticeOf(adults.offerId)).toMatchObject({ status: "sent", recipientCount: 1 });
    for (const reader of [t.owner, t.staff])
      expect((await loadOfferEditor(reader, adults.offerId, T)).noticeLine).toMatch(
        /^Members were told on /,
      );
    const everyone = await publish(t.owner);
    await sendOfferNotice(SYSTEM, everyone.offerId, T);
    expect((await loadOfferEditor(t.owner, everyone.offerId, T)).noticeLine).toMatch(
      /^Sent on .* fewer than 5 so far\./,
    );
  });
});

describe("[P3-08] the cap counts offer notifications (2 per shop per rolling 7 days)", () => {
  it("cap full: the offer still publishes, 'published, not notified', nobody is told", async () => {
    const t = await team();
    await member(t.shopId);
    // Two announcements already due this week: fixture rows (the app can't write a past send time, migration 0104).
    await sentAnnouncement(t.shopId, new Date(T.getTime() - 2 * DAY));
    await sentAnnouncement(t.shopId, new Date(T.getTime() - DAY));
    const r = await publish(t.owner);
    expect(r.status).toBe("live");
    expect(r.notice).toEqual({
      notice: "not_notified",
      message: OFFER_NOTICE_MESSAGES.notNotified(new Date(T.getTime() + 5 * DAY)),
    });
    expect(await noticeOf(r.offerId)).toBeNull();
    expect(await jobsFor(r.offerId)).toEqual([]);
  });

  it("an offer notification and an announcement use the cap; a third announcement is refused", async () => {
    const t = await team();
    await publish(t.owner);
    await announce(t.owner);
    expect((await errorOf(() => announce(t.owner))).code).toBe("CONFLICT");
  });

  it("3 offers published with notify at once → 3 live offers, exactly 2 notices", async () => {
    const t = await team();
    const results = await Promise.all([publish(t.owner), publish(t.owner), publish(t.owner)]);
    expect(results.map((r) => r.status)).toEqual(["live", "live", "live"]);
    expect(results.filter((r) => r.notice?.notice === "scheduled")).toHaveLength(2);
    expect(results.filter((r) => r.notice?.notice === "not_notified")).toHaveLength(1);
    expect(await slotsOf(t.shopId)).toHaveLength(2);
  });
});

describe("[P3-08] a later start: the notice goes at the start (minute sweep)", () => {
  it("held until the start; two workers at once send it once", async () => {
    const t = await team();
    const a = await member(t.shopId);
    const b = await member(t.shopId);
    const start = new Date(T.getTime() + 2 * DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    expect(r.notice).toEqual({ notice: "scheduled", sendAt: start });
    expect(await jobsFor(r.offerId)).toEqual([]);
    await sendDueOfferNotices(SYSTEM, new Date(start.getTime() - MIN));
    expect(await noticeOf(r.offerId)).toMatchObject({ status: "scheduled" });
    expect(await recipientsOf(r.offerId)).toEqual([]);
    const [one, two] = await Promise.all([
      sendOfferNotice(SYSTEM, r.offerId, start),
      sendOfferNotice(SYSTEM, r.offerId, start),
    ]);
    expect(one.recipients + two.recipients).toBe(2);
    expect(await recipientsOf(r.offerId)).toEqual([a, b].sort());
  });

  it("the start moved: the notice and its slot move with it; into a full window → not notified, slot freed", async () => {
    const t = await team();
    const start = new Date(T.getTime() + 2 * DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    const moved = new Date(start.getTime() + DAY);
    const edit = (to: Date) =>
      transaction(t.owner, (tx) =>
        updateOffer(
          t.owner,
          {
            ...fields({
              startsAt: to,
              endsAt: addLondonDays(to, 7),
              bannerUploadId: r.bannerUploadId,
            }),
            offerId: r.offerId,
            ip: IP,
          },
          tx,
          T,
        ),
      );
    expect((await edit(moved)).notice).toEqual({ notice: "scheduled", sendAt: moved });
    expect(await slotsOf(t.shopId)).toEqual([{ kind: "offer", refId: r.offerId, countsAt: moved }]);
    expect(await noticeOf(r.offerId)).toMatchObject({ sendAt: moved, status: "scheduled" });

    // Two announcements already fill the week before a later start: moving there can't notify.
    const later = new Date(T.getTime() + 12 * DAY);
    await announce(t.owner, new Date(T.getTime() + 10 * DAY));
    await announce(t.owner, new Date(T.getTime() + 11 * DAY));
    const full = await edit(later);
    expect(full.notice).toMatchObject({ notice: "not_notified" });
    expect(full.notice && "message" in full.notice ? full.notice.message : "").toMatch(
      /^Saved\. Members won't be told/,
    );
    expect(await noticeOf(r.offerId)).toBeNull();
    expect((await slotsOf(t.shopId)).filter((s) => s.kind === "offer")).toEqual([]);
  });

  it("a moved start on an offer without a notice takes none", async () => {
    const t = await team();
    const start = new Date(T.getTime() + 2 * DAY);
    const r = await publish(t.owner, {
      notify: false,
      startsAt: start,
      endsAt: addLondonDays(start, 7),
    });
    const moved = new Date(start.getTime() + DAY);
    const res = await transaction(t.owner, (tx) =>
      updateOffer(
        t.owner,
        {
          ...fields({
            notify: false,
            startsAt: moved,
            endsAt: addLondonDays(moved, 7),
            bannerUploadId: r.bannerUploadId,
          }),
          offerId: r.offerId,
          ip: IP,
        },
        tx,
        T,
      ),
    );
    expect(res.notice).toBeUndefined();
    expect(await slotsOf(t.shopId)).toEqual([]);
  });

  it("an offer that stops running mid-send stops the send there (sent to those reached)", async () => {
    const t = await team();
    await member(t.shopId);
    const r = await publish(t.owner);
    // A first page went out (the worker's state), then the owner ended it.
    await withScope(SYSTEM, (q) =>
      q.update(offerNotices).set({ status: "sending" }).where(eq(offerNotices.offerId, r.offerId)),
    );
    await transaction(t.owner, (tx) =>
      endOfferEarly(t.owner, { offerId: r.offerId, ip: IP }, tx, new Date(T.getTime() + MIN)),
    );
    expect(await sendOfferNotice(SYSTEM, r.offerId, new Date(T.getTime() + 2 * MIN))).toEqual({
      status: "sent",
      recipients: 0,
    });
    expect(await recipientsOf(r.offerId)).toEqual([]);
    // Its slot stays: it went out.
    expect(await slotsOf(t.shopId)).toHaveLength(1);
  });

  it("ended early before its start: the notice goes and its slot frees", async () => {
    const t = await team();
    const start = new Date(T.getTime() + DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    await transaction(t.owner, (tx) =>
      endOfferEarly(t.owner, { offerId: r.offerId, ip: IP }, tx, T),
    );
    expect(await noticeOf(r.offerId)).toBeNull();
    expect(await slotsOf(t.shopId)).toEqual([]);
  });

  it("[P3-08] P3-C close M1: End early while the worker is sending its notice: the end succeeds, the notice and its slot stay", async () => {
    const t = await team();
    const start = new Date(T.getTime() + DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    let release!: () => void;
    const released = new Promise<void>((res) => (release = res));
    let locked!: () => void;
    const isLocked = new Promise<void>((res) => (locked = res));
    // The send job's step: lock the notice, move it to sending, commit.
    const worker = db().transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM offer_notices WHERE offer_id = ${r.offerId}::uuid FOR UPDATE`,
      );
      locked();
      await released;
      await tx.execute(
        sql`UPDATE offer_notices SET status = 'sending' WHERE offer_id = ${r.offerId}::uuid`,
      );
    });
    await isLocked;
    const end = transaction(t.owner, (tx) =>
      endOfferEarly(t.owner, { offerId: r.offerId, ip: IP }, tx, T),
    );
    // Wait until End early is blocked on the worker's row lock, then let the worker commit.
    for (let i = 0; i < 100; i++) {
      const [w] = await db().execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if ((w?.n ?? 0) > 0) break;
      await new Promise((res) => setTimeout(res, 20));
    }
    release();
    await worker;
    await expect(end).resolves.toBeDefined();
    expect(await noticeOf(r.offerId)).toMatchObject({ status: "sending" });
    expect(await slotsOf(t.shopId)).toHaveLength(1);
  });

  it("removed (admin) or ended by its start: not sent, slot freed, on record", async () => {
    const t = await team();
    await member(t.shopId);
    const start = new Date(T.getTime() + DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    await db().execute(
      sql`UPDATE offers SET status = 'removed', removed_at = ${T.toISOString()}::timestamptz WHERE id = ${r.offerId}::uuid`,
    );
    expect(await sendOfferNotice(SYSTEM, r.offerId, start)).toEqual({
      status: "not_sent",
      recipients: 0,
    });
    expect(await slotsOf(t.shopId)).toEqual([]);
    expect(await recipientsOf(r.offerId)).toEqual([]);
    const [audit] = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "offer.notice_not_sent"), eq(auditLogs.entityId, r.offerId)));
    expect(audit?.meta).toMatchObject({ reason: "offer" });
  });

  it.each(["restricted", "closed"] as const)(
    "%s by its start: not sent, slot freed (C-141)",
    async (status) => {
      const t = await team();
      await member(t.shopId);
      const start = new Date(T.getTime() + DAY);
      const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
      await db()
        .update(shops)
        .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
        .where(eq(shops.id, t.shopId));
      expect(await sendOfferNotice(SYSTEM, r.offerId, start)).toEqual({
        status: "not_sent",
        recipients: 0,
      });
      expect(await slotsOf(t.shopId)).toEqual([]);
      expect(await recipientsOf(r.offerId)).toEqual([]);
    },
  );
});

describe("[P3-08] who an offer notification reaches", () => {
  it("a segment offer: only members in the segment at the send (lapsed: no visit in 30 days)", async () => {
    const t = await team();
    const old = new Date(T.getTime() - 40 * DAY);
    const lapsed = await member(t.shopId, { joinedAt: old, lastVisitAt: old });
    await member(t.shopId, { joinedAt: old, lastVisitAt: new Date(T.getTime() - DAY) });
    const r = await publish(t.owner, { audience: "segment", audienceSegment: "lapsed" });
    await sendOfferNotice(SYSTEM, r.offerId, T);
    expect(await recipientsOf(r.offerId)).toEqual([lapsed]);
    // A group can be one member: the owner reads no number.
    expect((await loadOfferEditor(t.owner, r.offerId, T)).noticeLine).toMatch(
      /^Members were told on /,
    );
  });

  it("an 18+ offer: only members who confirmed they're adults", async () => {
    const t = await team();
    const adult = await member(t.shopId, {}, true);
    await member(t.shopId, {}, false);
    const r = await publish(t.owner, { ageRestricted: true });
    await sendOfferNotice(SYSTEM, r.offerId, T);
    expect(await recipientsOf(r.offerId)).toEqual([adult]);
  });

  it("pages of 100 behind the cursor: 230 members get it once each", async () => {
    const t = await team();
    const users = await Promise.all(Array.from({ length: 230 }, () => member(t.shopId)));
    const r = await publish(t.owner);
    expect(await sendOfferNotice(SYSTEM, r.offerId, T)).toEqual({
      status: "sent",
      recipients: 230,
    });
    expect(await recipientsOf(r.offerId)).toEqual(users.sort());
  });
});

describe("[P3-08] database walls on offer notices (migration 0102)", () => {
  it("an offer's slot can't be dropped while its notice still counts (checked at commit)", async () => {
    const t = await team();
    const start = new Date(T.getTime() + DAY);
    const r = await publish(t.owner, { startsAt: start, endsAt: addLondonDays(start, 7) });
    const err = await errorOf(() =>
      transaction(t.owner, (tx) =>
        withScope(
          t.owner,
          (q) =>
            q
              .delete(shopNotices)
              .where(and(eq(shopNotices.kind, "offer"), eq(shopNotices.refId, r.offerId))),
          tx,
        ),
      ),
    );
    expect(err.message).toMatch(/keeps its slot/);
    expect(await slotsOf(t.shopId)).toHaveLength(1);
  });

  it("a notice can't be written without its slot, for an offer that didn't ask, or by staff without the permission", async () => {
    const t = await team();
    const quiet = await publish(t.owner, { notify: false });
    const insert = (scope: ShopScope, offerId: string) =>
      transaction(scope, (tx) =>
        withScope(
          scope,
          (q) => q.insert(offerNotices).values({ offerId, shopId: scope.shopId, sendAt: T }),
          tx,
        ),
      );
    expect((await errorOf(() => insert(t.owner, quiet.offerId))).message).toMatch(/asked for one/);
    const draft = await publish(t.owner, { publish: false });
    await db().execute(sql`UPDATE offers SET notify = true WHERE id = ${draft.offerId}::uuid`);
    expect((await errorOf(() => insert(t.owner, draft.offerId))).message).toMatch(/live offer/);
    expect((await errorOf(() => insert(t.staff, quiet.offerId))).code).toBe("42501");
    // A sent notice never changes, even for the worker's own role.
    const sent = await publish(t.owner);
    await sendOfferNotice(SYSTEM, sent.offerId, T);
    const update = await errorOf(() =>
      withScope(SYSTEM, (q) =>
        q
          .update(offerNotices)
          .set({ recipientCount: 99 })
          .where(eq(offerNotices.offerId, sent.offerId)),
      ),
    );
    expect(update.message).toMatch(/finished notice/);
    // Another shop sees none of it.
    const other = await team();
    const seen = await withScope(other.owner, (q) => q.select().from(offerNotices));
    expect(seen.filter((n) => n.shopId === t.shopId)).toEqual([]);
  });
});

describe("[P3-08] P3-C close S1: a new notice's send time is never in the past (migration 0104)", () => {
  it("[P3-08] an announcement or an offer notice inserted with a past send_at is refused at the database", async () => {
    const t = await team();
    const past = new Date(Date.now() - 10 * MIN);
    const announcement = await errorOf(() =>
      transaction(t.owner, (tx) =>
        insertAnnouncement(t.owner, tx, {
          id: newId(),
          title: "Tonight",
          body: "2-for-1 all evening.",
          offerId: null,
          adultsOnly: false,
          sendAt: past,
        }),
      ),
    );
    expect(announcement.code).toBe("23514");
    expect(announcement.message).toMatch(/never in the past/);
    const r = await publish(t.owner);
    await db().delete(offerNotices).where(eq(offerNotices.offerId, r.offerId));
    await db()
      .delete(shopNotices)
      .where(and(eq(shopNotices.kind, "offer"), eq(shopNotices.refId, r.offerId)));
    const notice = await errorOf(() =>
      transaction(t.owner, (tx) =>
        insertOfferNotice(t.owner, tx, { offerId: r.offerId, sendAt: past }),
      ),
    );
    expect(notice.code).toBe("23514");
    expect(notice.message).toMatch(/never in the past/);
  });
});

describe("[P3-14] who used each notice slot (human, 8 Dec: staff offer notices; migration 0118)", () => {
  /** A shop whose owner and offer-managing staff have names (the quota line shows them). */
  async function namedTeam(): Promise<Team & { ownerId: string; staffId: string }> {
    const shop = await makeShop({ name: "Brew & Bloom" });
    const o = await makeUser({ name: "Aisha Khan" });
    const s = await makeUser({ name: "Sam Patel" });
    await makeStaff(shop.id, o.id, "owner");
    await makeStaff(shop.id, s.id, "staff", { canManageOffers: true });
    return {
      shopId: shop.id,
      owner: mintShopScope({ userId: o.id, shopId: shop.id, role: "owner" }),
      staff: mintShopScope({ userId: s.id, shopId: shop.id, role: "staff" }),
      ownerId: o.id,
      staffId: s.id,
    };
  }
  const usedByOf = async (refId: string) =>
    (
      await db()
        .select({ usedBy: shopNotices.usedBy })
        .from(shopNotices)
        .where(eq(shopNotices.refId, refId))
    )[0]?.usedBy;

  it("staff publishing a notified offer: the slot names them for the owner only; the owner moving its start takes it over", async () => {
    const t = await namedTeam();
    const start = new Date(T.getTime() + 2 * DAY);
    const r = await publish(t.staff, { startsAt: start, endsAt: addLondonDays(start, 7) });
    expect(await usedByOf(r.offerId)).toBe(t.staffId);

    const ownerView = await loadAnnouncements(t.owner, T);
    expect(ownerView.usedByLabel).toMatch(/^Used: Sam Patel \(offer\), /);
    // The staff's own (read-only) page still loads; it shows kinds and times, never names (shop_team() is owner-only).
    const staffView = await loadAnnouncements(t.staff, T);
    expect(staffView.usedByLabel).toMatch(/^Used: Offer, /);
    expect(staffView.usedByLabel).not.toContain("Sam");

    // A moved start frees the slot and takes it again as whoever moved it (accepted, DECISIONS P3-14 step H).
    const moved = new Date(start.getTime() + DAY);
    await transaction(t.owner, (tx) =>
      updateOffer(
        t.owner,
        {
          ...fields({
            startsAt: moved,
            endsAt: addLondonDays(moved, 7),
            bannerUploadId: r.bannerUploadId,
          }),
          offerId: r.offerId,
          ip: IP,
        },
        tx,
        T,
      ),
    );
    expect(await usedByOf(r.offerId)).toBe(t.ownerId);
    expect((await loadAnnouncements(t.owner, T)).usedByLabel).toMatch(
      /^Used: Aisha Khan \(offer\), /,
    );
  });

  it("the database sets it: an app-sent name is overwritten, the worker's happy-hour slot has none (automatic)", async () => {
    const t = await namedTeam();
    const offerId = await makeOffer(t.shopId, { notify: true });
    // A web-role writer that names someone else gets its own user id (shop_notices_used_by).
    await transaction(t.staff, async (tx) => {
      await insertOfferNotice(t.staff, tx, { offerId, sendAt: T });
      await withScope(
        t.staff,
        (q) =>
          q.insert(shopNotices).values({
            id: newId(),
            shopId: t.shopId,
            kind: "offer",
            refId: offerId,
            countsAt: T,
            usedBy: t.ownerId,
          }),
        tx,
      );
    });
    expect(await usedByOf(offerId)).toBe(t.staffId);

    const hhId = newId();
    await transaction(SYSTEM, async (tx) => {
      await insertHappyHourNotice(SYSTEM, tx, {
        id: hhId,
        shopId: t.shopId,
        startsAt: new Date(T.getTime() - MIN),
        endsAt: new Date(T.getTime() + HOUR),
        percent: 200,
        sendAt: T,
        status: "sending",
        skipReason: null,
      });
      expect(
        await takeNoticeSlot(SYSTEM, tx, {
          shopId: t.shopId,
          kind: "happy_hour",
          refId: hhId,
          at: T,
        }),
      ).toEqual({
        ok: true,
      });
    });
    expect(await usedByOf(hhId)).toBeNull();
    expect((await loadAnnouncements(t.owner, T)).usedByLabel).toMatch(
      /^Used: Sam Patel \(offer\), .* · Happy hour \(automatic\), /,
    );
  });

  it("a notice never changes: the worker can't name someone; deleting the user clears it and keeps the slot", async () => {
    const t = await namedTeam();
    const start = new Date(T.getTime() + 2 * DAY);
    const r = await publish(t.staff, { startsAt: start, endsAt: addLondonDays(start, 7) });
    const refused: unknown = await withScope(SYSTEM, (q) =>
      q.update(shopNotices).set({ usedBy: t.ownerId }).where(eq(shopNotices.refId, r.offerId)),
    ).catch((e: unknown) => e);
    expect(String((refused as { cause?: unknown } | undefined)?.cause)).toMatch(
      /a notice never changes/,
    );
    expect(await usedByOf(r.offerId)).toBe(t.staffId);
    // Clearing it by hand is refused too: only the FK's own update (a delete of the user) may (security review LOW 1).
    const cleared: unknown = await withScope(SYSTEM, (q) =>
      q.update(shopNotices).set({ usedBy: null }).where(eq(shopNotices.refId, r.offerId)),
    ).catch((e: unknown) => e);
    expect(String((cleared as { cause?: unknown } | undefined)?.cause)).toMatch(
      /a notice never changes/,
    );
    expect(await usedByOf(r.offerId)).toBe(t.staffId);

    // A user deleted outright (the demo reset deletes users before shops): ON DELETE SET NULL passes the cap guard.
    const tmp = await makeUser({ name: "Temp Staff" });
    await makeStaff(t.shopId, tmp.id, "staff", { canManageOffers: true });
    const tmpScope = mintShopScope({ userId: tmp.id, shopId: t.shopId, role: "staff" });
    const offer2 = await makeOffer(t.shopId, { notify: true });
    const at2 = new Date(T.getTime() + 3 * DAY);
    await transaction(tmpScope, async (tx) => {
      await insertOfferNotice(tmpScope, tx, { offerId: offer2, sendAt: at2 });
      expect(
        await takeNoticeSlot(tmpScope, tx, {
          shopId: t.shopId,
          kind: "offer",
          refId: offer2,
          at: at2,
        }),
      ).toEqual({
        ok: true,
      });
    });
    expect(await usedByOf(offer2)).toBe(tmp.id);
    await db().delete(users).where(eq(users.id, tmp.id));
    expect(await usedByOf(offer2)).toBeNull();
    expect(await slotsOf(t.shopId)).toHaveLength(2);
  });
});
