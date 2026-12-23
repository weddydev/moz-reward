import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  feedback,
  memberships,
  moderationActions,
  moderationItems,
  notifications,
  offerClaims,
  offers,
  outbox,
  privateOfferFlags,
  privateOffers,
  privateOfferTargets,
  savedOffers,
  sellerStrikes,
  shops,
} from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { insertPrivateRecipients } from "@/server/repos/marketing";
import { readDelivery } from "@/server/repos/private-offers";
import { decideItem } from "@/server/services/moderation";
import { readItemPage, readQueuePage } from "@/server/services/moderation-queue";
import { CLAIM_MESSAGES, claimOffer } from "@/server/services/offer-claims";
import { remindSavedOffers } from "@/server/services/offer-reminders-job";
import {
  deliverPrivateOffer,
  privateOfferSent,
  sendPrivateOffer,
  skipPrivateOffer,
} from "@/server/services/private-offers";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** P3-06 step D: marketing consent, private offers and reminders (plan `docs/phases/P3-06-plan.md` §5, §9). */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SYSTEM = systemScope("private offer tests");

type Over = Partial<typeof memberships.$inferInsert> & { adult?: boolean };

/** A member who accepts marketing, unless `over` says otherwise. */
async function member(shopId: string, { adult = false, ...over }: Over = {}) {
  const u = await makeUser();
  await makeCustomerProfile(u.id, {
    isAdultConfirmed: adult,
    adultConfirmedAt: adult ? new Date() : null,
  });
  const m = await makeMembership(u.id, shopId, { marketingOptIn: true, ...over });
  return { userId: u.id, membershipId: m.id, scope: mintCustomerScope({ userId: u.id }) };
}

async function team(shopId: string, role: "owner" | "staff" = "owner") {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role);
  return mintShopScope({ userId: u.id, shopId, role });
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

const offerInput = (
  target: { membershipId: string } | { segment: "lapsed" | "close" | "top" | "new" },
  over: { ageRestricted?: boolean; endsAt?: Date } = {},
) => ({
  title: "A coffee on us",
  description: "Any hot drink, this week.",
  terms: null,
  endsAt: new Date(Date.now() + 7 * DAY),
  ageRestricted: false,
  target,
  ip: "127.0.0.1",
  ...over,
});

const notices = (userId: string, type = "private_offer") =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
const received = async (offerId: string) =>
  (
    await db()
      .select({ id: privateOffers.membershipId })
      .from(privateOffers)
      .where(eq(privateOffers.offerId, offerId))
  ).map((r) => r.id);

/** The shop sends, then the job delivers (as the worker runs it). */
async function send(
  owner: Awaited<ReturnType<typeof team>>,
  input: ReturnType<typeof offerInput>,
  now?: Date,
) {
  const { offerId } = await transaction(owner, (tx) => sendPrivateOffer(owner, input, tx, now));
  const run = () => deliverPrivateOffer(SYSTEM, { offerId, shopId: owner.shopId }, now);
  return { offerId, run, result: await run() };
}

describe("[P3-06] sending a private offer", () => {
  it("[P3-06] stores the offer, its target and one job; the shop learns nothing about recipients", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const m = await member(shop.id, { marketingOptIn: false });
    const res = await transaction(owner, (tx) =>
      sendPrivateOffer(owner, offerInput({ membershipId: m.membershipId }), tx),
    );
    expect(Object.keys(res)).toEqual(["offerId"]);
    const [offer] = await db().select().from(offers).where(eq(offers.id, res.offerId));
    expect(offer).toMatchObject({ audience: "private", status: "live", bannerUploadId: null });
    const [target] = await db()
      .select()
      .from(privateOfferTargets)
      .where(eq(privateOfferTargets.offerId, res.offerId));
    expect(target).toMatchObject({ membershipId: m.membershipId, segment: null });
    const jobs = await db()
      .select()
      .from(outbox)
      .where(sql`${outbox.payload}::text LIKE ${`%${res.offerId}%`}`);
    expect(jobs.map((j) => j.jobName)).toEqual(["private-offer"]);
  });

  it("[P3-06] refuses staff without the permission, another shop's member, a bad end and a lapsed plan", async () => {
    const shop = await makeShop({ status: "active" });
    const other = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const staff = await team(shop.id, "staff");
    const mine = await member(shop.id);
    const theirs = await member(other.id);
    const attempt = (scope: typeof owner, input: ReturnType<typeof offerInput>) =>
      appError(() => transaction(scope, (tx) => sendPrivateOffer(scope, input, tx)));
    const ok = { membershipId: mine.membershipId };
    expect((await attempt(staff, offerInput(ok))).code).toBe("FORBIDDEN");
    expect((await attempt(owner, offerInput({ membershipId: theirs.membershipId }))).code).toBe(
      "NOT_FOUND",
    );
    const short = offerInput(ok, { endsAt: new Date(Date.now() + HOUR) });
    expect((await attempt(owner, short)).code).toBe("VALIDATION");
    await db().update(shops).set({ status: "suspended" }).where(eq(shops.id, shop.id));
    expect((await attempt(owner, offerInput(ok))).code).toBe("PLAN_RESTRICTED");
  });
});

describe("[P3-06] delivering a private offer (marketing consent)", () => {
  it("[P3-06] a segment send reaches only opted-in, unmuted, current members, once", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const yes = await member(shop.id);
    const refused = [
      await member(shop.id, { marketingOptIn: false }),
      await member(shop.id, { marketingOptIn: null }),
      await member(shop.id, { muted: true }),
      await member(shop.id, { leftAt: new Date() }),
      // Not new this month, so outside the segment.
      await member(shop.id, { joinedAt: new Date(Date.now() - 60 * DAY) }),
    ];
    const s = await send(owner, offerInput({ segment: "new" }));
    expect(s.result).toEqual({ sent: 1 });
    expect(await received(s.offerId)).toEqual([yes.membershipId]);
    expect(await s.run()).toEqual({ sent: 0 });
    expect(await notices(yes.userId)).toMatchObject([
      { category: "marketing", shopId: shop.id, payload: { offerId: s.offerId } },
    ]);
    for (const m of refused) expect(await notices(m.userId)).toEqual([]);
  });

  it("[P3-06] the whole pipe: the member's inbox and one push job; the owner's answer is the same for a member who said no", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const yes = await member(shop.id);
    const no = await member(shop.id, { marketingOptIn: false });
    const now = new Date();
    const said = [];
    for (const m of [yes, no]) {
      await send(owner, offerInput({ membershipId: m.membershipId }), now);
      said.push(await transaction(owner, (tx) => privateOfferSent(owner, tx, now)));
    }
    expect(said[0]).toMatch(
      /^Sent\. Members who said yes to your offers get it in their inbox now/,
    );
    expect(said[1]).toBe(said[0]);
    const [notice, ...more] = await notices(yes.userId);
    expect(more).toEqual([]);
    expect(await notices(no.userId)).toEqual([]);
    const pushes = await db()
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        sql`${outbox.jobName} = 'push-system' AND ${outbox.payload}->'data'->'notificationIds' ? ${notice?.id ?? ""}`,
      );
    expect(pushes).toHaveLength(1);
  });

  it("[P3-06] a shop outside the UK is told when phones ring on its own clock", async () => {
    const shop = await makeShop({ status: "active", country: "IN" });
    const owner = await team(shop.id);
    const at = (iso: string) =>
      transaction(owner, (tx) => privateOfferSent(owner, tx, new Date(iso)));
    expect(await at("2026-12-23T19:30:00Z")).toContain("Phones ring at 08:00."); // 01:00 there
    expect(await at("2026-12-23T03:00:00Z")).not.toContain("Phones"); // 08:30 there, 03:00 in the UK
  });

  it("[P3-06] lapsed, close and top segments follow the Customers page's rules", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const old = await member(shop.id, {
      joinedAt: new Date(Date.now() - 60 * DAY),
      lastVisitAt: new Date(Date.now() - 31 * DAY),
    });
    await member(shop.id);
    expect(await received((await send(owner, offerInput({ segment: "lapsed" }))).offerId)).toEqual([
      old.membershipId,
    ]);
    // No programme and no spend: nobody is close to a reward or a top spender, and neither query fails.
    for (const segment of ["close", "top"] as const)
      expect((await send(owner, offerInput({ segment }))).result).toEqual({ sent: 0 });
  });

  it("[P3-06] more members than one page all receive it", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const users = await Promise.all(Array.from({ length: 103 }, () => makeUser()));
    await Promise.all(users.map((u) => makeMembership(u.id, shop.id, { marketingOptIn: true })));
    const s = await send(owner, offerInput({ segment: "new" }));
    expect(s.result).toEqual({ sent: 103 });
    expect(new Set(await received(s.offerId)).size).toBe(103);
  });

  it("[P3-06] an 18+ private offer reaches only confirmed adults", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    await member(shop.id);
    const adult = await member(shop.id, { adult: true });
    const s = await send(owner, offerInput({ segment: "new" }, { ageRestricted: true }));
    expect(await received(s.offerId)).toEqual([adult.membershipId]);
  });

  it("[P3-06] at most 2 private offers per member per shop in 7 days, also from parallel sends", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const m = await member(shop.id);
    const to = offerInput(
      { membershipId: m.membershipId },
      { endsAt: new Date(Date.now() + 20 * DAY) },
    );
    const ids = await Promise.all(
      [1, 2, 3].map(() => transaction(owner, (tx) => sendPrivateOffer(owner, to, tx))),
    );
    const runs = await Promise.all(
      ids.map(({ offerId }) => deliverPrivateOffer(SYSTEM, { offerId, shopId: shop.id })),
    );
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(2);
    expect(await notices(m.userId)).toHaveLength(2);
    const later = await transaction(owner, (tx) => sendPrivateOffer(owner, to, tx));
    const job = { offerId: later.offerId, shopId: shop.id };
    expect(await deliverPrivateOffer(SYSTEM, job, new Date(Date.now() + 6 * DAY))).toEqual({
      sent: 0,
    });
    expect(await deliverPrivateOffer(SYSTEM, job, new Date(Date.now() + 8 * DAY))).toEqual({
      sent: 1,
    });
  });

  it("[P3-06] nothing goes out once the offer ended, the shop is paused, or for another shop's job", async () => {
    const shop = await makeShop({ status: "active" });
    const other = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const m = await member(shop.id);
    const { offerId } = await transaction(owner, (tx) =>
      sendPrivateOffer(owner, offerInput({ membershipId: m.membershipId }), tx),
    );
    const job = { offerId, shopId: shop.id };
    expect(await deliverPrivateOffer(SYSTEM, { offerId, shopId: other.id })).toEqual({ sent: 0 });
    expect(await deliverPrivateOffer(SYSTEM, job, new Date(Date.now() + 8 * DAY))).toEqual({
      sent: 0,
    });
    for (const status of ["restricted", "suspended", "closed"] satisfies ShopStatus[]) {
      await db()
        .update(shops)
        .set({ status, ...(status === "closed" ? { closedAt: new Date() } : {}) })
        .where(eq(shops.id, shop.id));
      expect(await deliverPrivateOffer(SYSTEM, job), status).toEqual({ sent: 0 });
    }
    expect(await notices(m.userId)).toEqual([]);
  });

  it("[P3-07] removing or ending the offer stops a send already under way at its next page", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const m = await member(shop.id);
    for (const set of [
      { status: "removed" as const, removedAt: new Date(), removedReason: "Misleading price" },
      { status: "ended" as const, endedAt: new Date() },
    ]) {
      const { offerId } = await transaction(owner, (tx) =>
        sendPrivateOffer(owner, offerInput({ segment: "new" }), tx),
      );
      const now = new Date();
      const delivery = await readDelivery(SYSTEM, { offerId, shopId: shop.id }, now);
      expect(delivery, set.status).not.toBeNull();
      if (!delivery) continue;
      // The job read the offer as live; the admin or the shop stops it before the next page.
      await db().update(offers).set(set).where(eq(offers.id, offerId));
      const page = await transaction(SYSTEM, (tx) =>
        insertPrivateRecipients(SYSTEM, tx, delivery, { after: null, limit: 100, now }),
      );
      expect(page, set.status).toEqual({ userIds: [], last: null });
      expect(await received(offerId), set.status).toEqual([]);
    }
    expect(await notices(m.userId)).toEqual([]);
  });

  it("[P3-01] flags each recipient who left feedback here in the last 14 days; the offer still sends", async () => {
    const [shop, other] = await Promise.all([
      makeShop({ status: "active" }),
      makeShop({ status: "active" }),
    ]);
    const owner = await team(shop.id);
    const now = new Date();
    const [recent, old, none] = await Promise.all([
      member(shop.id),
      member(shop.id),
      member(shop.id),
    ]);
    const elsewhere = await makeMembership(none.userId, other.id);
    const gave = (shopId: string, membershipId: string, days: number) => ({
      shopId,
      membershipId,
      stars: 3,
      idempotencyKey: newId(),
      createdAt: new Date(now.getTime() - days * DAY),
    });
    await db()
      .insert(feedback)
      .values([
        gave(shop.id, recent.membershipId, 13),
        gave(shop.id, recent.membershipId, 2),
        gave(shop.id, old.membershipId, 15),
        gave(other.id, elsewhere.id, 1),
      ]);
    const { offerId } = await send(owner, offerInput({ segment: "new" }));
    expect(await received(offerId)).toHaveLength(3);
    const flags = await db()
      .select()
      .from(privateOfferFlags)
      .where(eq(privateOfferFlags.offerId, offerId));
    expect(flags.map((f) => f.membershipId)).toEqual([recent.membershipId]);
  });
});

describe("[P4-04] a private offer flag in the moderation queue (plan D12; PRODUCT §16)", () => {
  it("a flag opens one private-offer-flag item the moderator sees in the queue; Dismiss decides it with no strike", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const [a, b] = await Promise.all([member(shop.id), member(shop.id)]);
    const now = Date.now();
    await db()
      .insert(feedback)
      .values(
        [a, b].map((m) => ({
          shopId: shop.id,
          membershipId: m.membershipId,
          stars: 2,
          idempotencyKey: newId(),
          createdAt: new Date(now - 2 * DAY),
        })),
      );
    const { offerId } = await send(owner, offerInput({ segment: "new" }));
    expect(
      await db().select().from(privateOfferFlags).where(eq(privateOfferFlags.offerId, offerId)),
    ).toHaveLength(2);
    // Two flagged recipients, one open item for the offer (one open item per target).
    const items = await db()
      .select()
      .from(moderationItems)
      .where(
        and(eq(moderationItems.kind, "private_offer_flag"), eq(moderationItems.targetId, offerId)),
      );
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toMatchObject({
      source: "flag",
      status: "open",
      shopId: shop.id,
      subjectUserId: null,
    });

    const mod = await makeUser();
    await makeAdmin(mod.id, "moderator");
    const scope = mintAdminScope({ userId: mod.id, role: "moderator" });
    let after: Parameters<typeof readQueuePage>[1]["after"] = null;
    const listed: string[] = [];
    for (let page = 0; page < 20; page++) {
      const q = await readQueuePage(scope, {
        status: "open",
        kind: "private_offer_flag",
        breached: false,
        after,
      });
      listed.push(...q.items.map((i) => i.id));
      if (!q.next) break;
      after = q.next;
    }
    expect(listed).toContain(item!.id);
    expect((await readItemPage(scope, item!.id)).item).toMatchObject({
      kind: "private_offer_flag",
    });

    await transaction(scope, (tx) =>
      decideItem(
        scope,
        { itemId: item!.id, action: "dismiss", reason: null, expectedVersion: item!.version },
        { tx, ip: "local", afterCommit: () => undefined, bumpFeed: async () => {} },
      ),
    );
    const [decided] = await db()
      .select()
      .from(moderationItems)
      .where(eq(moderationItems.id, item!.id));
    expect(decided?.status).toBe("decided");
    const actions = await db()
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.itemId, item!.id));
    expect(actions.map((x) => x.action)).toEqual(["dismiss"]);
    expect(
      await db().select().from(sellerStrikes).where(eq(sellerStrikes.actionId, actions[0]!.id)),
    ).toEqual([]);
  });
});

describe("[P3-06] Accept and Skip", () => {
  async function sent() {
    const shop = await makeShop({ status: "active" });
    const owner = await team(shop.id);
    const m = await member(shop.id);
    const { offerId } = await send(owner, offerInput({ membershipId: m.membershipId }));
    return {
      shop,
      m,
      offerId,
      accept: (now?: Date) => transaction(m.scope, (tx) => claimOffer(m.scope, offerId, tx, now)),
      skip: () => transaction(m.scope, (tx) => skipPrivateOffer(m.scope, offerId, tx)),
    };
  }
  const status = async (offerId: string) =>
    (await db().select().from(privateOffers).where(eq(privateOffers.offerId, offerId)))[0]?.status;

  it("[P3-06] Accept makes the claim, also after muting the shop; a second Accept and a late Skip are refused", async () => {
    const s = await sent();
    await db().update(memberships).set({ muted: true }).where(eq(memberships.id, s.m.membershipId));
    expect((await s.accept()).code).toMatch(/^[0-9A-Z]{6}$/);
    expect(await status(s.offerId)).toBe("accepted");
    expect((await appError(s.accept)).message).toBe(CLAIM_MESSAGES.alreadyClaimed);
    expect((await appError(s.skip)).code).toBe("CONFLICT");
  });

  it("[P3-06] Skip, then Accept from a stale tab is refused; Skip twice is fine", async () => {
    const s = await sent();
    await s.skip();
    await s.skip();
    const err = await appError(s.accept);
    expect([err.code, err.message]).toEqual(["CONFLICT", CLAIM_MESSAGES.skipped]);
    expect(await status(s.offerId)).toBe("skipped");
    expect(await db().select().from(offerClaims).where(eq(offerClaims.offerId, s.offerId))).toEqual(
      [],
    );
  });

  it("[P3-06] accepting after the offer ended is refused and leaves it undecided", async () => {
    const s = await sent();
    const err = await appError(() => s.accept(new Date(Date.now() + 8 * DAY)));
    expect(err.message).toBe(CLAIM_MESSAGES.expired);
    expect(await status(s.offerId)).toBe("sent");
  });

  it("[P3-06] someone else's private offer can't be accepted or skipped", async () => {
    const s = await sent();
    const x = await member(s.shop.id);
    const accept = () => transaction(x.scope, (tx) => claimOffer(x.scope, s.offerId, tx));
    const skip = () => transaction(x.scope, (tx) => skipPrivateOffer(x.scope, s.offerId, tx));
    expect((await appError(accept)).code).toBe("NOT_FOUND");
    expect((await appError(skip)).code).toBe("NOT_FOUND");
  });
});

describe("[P3-06] saved-offer reminders", () => {
  const save = (userId: string, offerId: string, createdAt = new Date(Date.now() - 2 * DAY)) =>
    db().insert(savedOffers).values({ userId, offerId, createdAt });
  const remindedAt = async (userId: string) =>
    (await db().select().from(savedOffers).where(eq(savedOffers.userId, userId)))[0]?.remindedAt;
  const reminders = (userId: string) => notices(userId, "offer_reminder");
  const endingSoon = (shopId: ShopId, over = {}) =>
    makeOffer(shopId, {
      startsAt: new Date(Date.now() - 5 * DAY),
      endsAt: new Date(Date.now() + 20 * HOUR),
      ...over,
    });

  it("[P3-06] one reminder 24 h before the end; a re-run sends nothing", async () => {
    const shop = await makeShop({ status: "active" });
    const m = await member(shop.id);
    const offerId = await endingSoon(shop.id);
    await save(m.userId, offerId);
    await remindSavedOffers(SYSTEM);
    await Promise.all([remindSavedOffers(SYSTEM), remindSavedOffers(SYSTEM)]);
    expect(await reminders(m.userId)).toMatchObject([
      { category: "marketing", payload: { offerId, shopId: shop.id } },
    ]);
    expect(await remindedAt(m.userId)).toBeInstanceOf(Date);
  });

  it("[P3-06] consent refused: stamped but never sent, also after unmuting", async () => {
    const shop = await makeShop({ status: "active" });
    const elsewhere = await makeShop({ status: "active" });
    const offerId = await endingSoon(shop.id);
    const people = [
      await member(shop.id, { muted: true }),
      await member(shop.id, { marketingOptIn: false }),
      await member(elsewhere.id), // never joined this shop
    ];
    for (const p of people) await save(p.userId, offerId);
    await remindSavedOffers(SYSTEM);
    await db().update(memberships).set({ muted: false });
    await remindSavedOffers(SYSTEM);
    for (const p of people) {
      expect(await remindedAt(p.userId)).toBeInstanceOf(Date);
      expect(await reminders(p.userId)).toEqual([]);
    }
  });

  it("[P3-06] saved after its reminder time, not due yet, or ended early: no reminder, no stamp", async () => {
    const shop = await makeShop({ status: "active" });
    const late = await member(shop.id);
    await save(late.userId, await endingSoon(shop.id), new Date(Date.now() - HOUR));
    const early = await member(shop.id);
    await save(
      early.userId,
      await endingSoon(shop.id, { endsAt: new Date(Date.now() + 25 * HOUR) }),
    );
    const ended = await member(shop.id);
    const stopped = await endingSoon(shop.id);
    await save(ended.userId, stopped);
    await db()
      .update(offers)
      .set({ status: "ended", endedAt: new Date() })
      .where(eq(offers.id, stopped));
    await remindSavedOffers(SYSTEM);
    for (const p of [late, early, ended]) {
      expect(await reminders(p.userId)).toEqual([]);
      expect(await remindedAt(p.userId)).toBeNull();
    }
  });

  it("[P3-06] an offer that turned 18+ reminds only confirmed adults", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await endingSoon(shop.id, { ageRestricted: true });
    const young = await member(shop.id);
    const adult = await member(shop.id, { adult: true });
    for (const p of [young, adult]) await save(p.userId, offerId);
    await remindSavedOffers(SYSTEM);
    expect(await reminders(young.userId)).toEqual([]);
    expect(await reminders(adult.userId)).toHaveLength(1);
  });

  it("[P3-06] a Daily Drop reminds at 17:00 UK, in winter and summer time", async () => {
    for (const [start, end, before, at] of [
      [
        "2027-01-12T09:00:00Z",
        "2027-01-13T00:00:00Z",
        "2027-01-12T16:59:00Z",
        "2027-01-12T17:00:00Z",
      ],
      [
        "2027-07-12T08:00:00Z",
        "2027-07-12T23:00:00Z",
        "2027-07-12T15:59:00Z",
        "2027-07-12T16:00:00Z",
      ],
    ] as const) {
      const shop = await makeShop({ status: "active" });
      const m = await member(shop.id);
      const offerId = await makeOffer(shop.id, {
        kind: "daily_drop",
        startsAt: new Date(start),
        endsAt: new Date(end),
      });
      await save(m.userId, offerId, new Date(Date.parse(start) + HOUR));
      await remindSavedOffers(SYSTEM, new Date(before));
      expect(await reminders(m.userId), before).toEqual([]);
      await remindSavedOffers(SYSTEM, new Date(at));
      expect(await reminders(m.userId), at).toHaveLength(1);
    }
  });
  it("[P3-07] sold out, or used up by the saver: no reminder, no stamp (a later stock rise still reminds)", async () => {
    const shop = await makeShop({ status: "active" });
    const soldOut = await member(shop.id);
    const gone = await endingSoon(shop.id, { stockLimit: 1 });
    await save(soldOut.userId, gone);
    const claimer = await member(shop.id);
    await transaction(claimer.scope, (tx) => claimOffer(claimer.scope, gone, tx));
    const used = await member(shop.id);
    const twice = await endingSoon(shop.id, { claimsPerCustomer: 2 });
    await save(used.userId, twice);
    for (let i = 0; i < 2; i += 1)
      await transaction(used.scope, (tx) => claimOffer(used.scope, twice, tx));
    const halfway = await member(shop.id);
    await save(halfway.userId, twice);
    await transaction(halfway.scope, (tx) => claimOffer(halfway.scope, twice, tx));
    await remindSavedOffers(SYSTEM);
    for (const p of [soldOut, used]) {
      expect(await reminders(p.userId)).toEqual([]);
      expect(await remindedAt(p.userId)).toBeNull();
    }
    expect(await reminders(halfway.userId)).toHaveLength(1);
    await db().update(offers).set({ stockLimit: 5 }).where(eq(offers.id, gone));
    await remindSavedOffers(SYSTEM);
    expect(await reminders(soldOut.userId)).toHaveLength(1);
  });

  it("[P3-07] a segment offer reminds only savers still in its segment", async () => {
    const shop = await makeShop({ status: "active" });
    const offerId = await endingSoon(shop.id, { audience: "segment", audienceSegment: "new" });
    const inside = await member(shop.id);
    const outside = await member(shop.id, { joinedAt: new Date(Date.now() - 60 * DAY) });
    const left = await member(shop.id, { leftAt: new Date() });
    for (const p of [inside, outside, left]) await save(p.userId, offerId);
    await remindSavedOffers(SYSTEM);
    expect(await reminders(inside.userId)).toHaveLength(1);
    for (const p of [outside, left]) {
      expect(await reminders(p.userId)).toEqual([]);
      expect(await remindedAt(p.userId)).toBeNull();
    }
  });
});
