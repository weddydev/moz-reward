import { readFileSync } from "node:fs";
import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { FEATURED_MESSAGES } from "@/lib/featured-slots";
import { newId } from "@/lib/id";
import { addDays, londonDate } from "@/lib/time";
import { type AdminScope, mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, featuredSlots } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { type Executor, withScope } from "@/server/repos/_base";
import { suspendShop } from "@/server/services/admin-shops";
import {
  cancelSlot,
  createSlot,
  editSlot,
  guardError,
  PAYMENT_MESSAGES,
  readFeaturedPage,
  recordSlotPayment,
} from "@/server/services/featured-slots";
import { loadFeatured } from "@/server/services/offers-feed";
import { bumpOffersFeed } from "@/server/services/offers-feed-cache";
import {
  makeCustomerProfile,
  makeOffer,
  makeShop,
  makeUser,
  setShopPlan,
  setShopStatus,
} from "../fixtures/factories";
import { admin, IP } from "../support/billing";

/**
 * P3-13 (PRODUCT §10, §15, §16; COMPLIANCE §6; DECISIONS 5 Dec "P3-13"): admin Featured slots. The service (booking,
 * move, cancel, payment once, plan states C-142, idempotent booking), migration 0091's guard straight against the
 * database (max 3 at any instant under one lock, one slot per shop, payment once, frozen cancelled/ended slots, READ
 * COMMITTED only), the C-202 admin writes, and the feed hiding a shop suspended mid-slot at once (C-138).
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A whole hour two days ahead: every window below starts from it. */
const base = (): number => Math.ceil((Date.now() + 2 * DAY) / HOUR) * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();
const win = (fromH: number, toH: number, b = base()) => ({
  startsAt: iso(b + fromH * HOUR),
  endsAt: iso(b + toH * HOUR),
});

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

async function messageOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.message;
    throw err;
  }
  return undefined;
}

/** The Postgres error code and constraint of a direct statement (undefined when it succeeds). */
async function pgOf(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run();
  } catch (err) {
    const e = err as {
      code?: string;
      constraint_name?: string;
      cause?: { code?: string; constraint_name?: string };
    };
    const code = e.cause?.code ?? e.code ?? "error";
    const constraint = e.cause?.constraint_name ?? e.constraint_name;
    return constraint ? { code, constraint } : { code };
  }
  return {};
}

async function shopCode(
  status: "active" | "restricted" | "suspended" | "closed" | "pending" = "active",
) {
  const shop = await makeShop();
  if (status !== "active") await setShopStatus(shop.id, status);
  return { id: shop.id, code: shop.shopCode };
}

const book = (
  scope: AdminScope,
  shop: { code: string },
  w: { startsAt: string; endsAt: string },
  now?: Date,
) => createSlot(scope, { shopCode: shop.code, ...w, requestId: newId() }, IP, now);

const slotRow = async (id: string) => {
  const [row] = await db().select().from(featuredSlots).where(eq(featuredSlots.id, id));
  if (!row) throw new Error("no slot");
  return row;
};

const auditsOf = (id: string) =>
  db()
    .select({
      action: auditLogs.action,
      entity: auditLogs.entity,
      actorId: auditLogs.actorId,
      meta: auditLogs.meta,
    })
    .from(auditLogs)
    .where(eq(auditLogs.entityId, id))
    .orderBy(asc(auditLogs.at));

/** A slot written straight by the database owner (the guard still runs): a running or ended one, say. */
async function rawSlot(shopId: string, startsAt: Date, endsAt: Date): Promise<string> {
  const id = newId();
  await db().insert(featuredSlots).values({ id, shopId, startsAt, endsAt });
  return id;
}

let owner: AdminScope;
let finance: AdminScope;

beforeEach(async () => {
  // The max-3 rule is global: start every test from an empty table.
  await db().delete(featuredSlots);
  owner = await admin("owner");
  finance = await admin("finance");
});

describe("[P3-13] booking: max 3 at any instant, one slot per shop", () => {
  it("[P3-13] two admins booking the 4th overlapping slot at once: exactly one succeeds", async () => {
    const b = base();
    await book(owner, await shopCode(), win(0, 4, b));
    await book(owner, await shopCode(), win(1, 5, b));
    const [c, d] = [await shopCode(), await shopCode()];
    const results = await Promise.allSettled([
      book(owner, c, win(2, 6, b)),
      book(finance, d, win(3, 7, b)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected");
    expect(isAppError(lost?.reason) && lost.reason.code).toBe("CONFLICT");
    expect(isAppError(lost?.reason) && lost.reason.message).toBe(FEATURED_MESSAGES.full());
    expect(await db().select().from(featuredSlots)).toHaveLength(3);
  });

  it("[P3-13] a slot overlapping three others by 1 minute is refused; touching ends and a staircase are allowed", async () => {
    const b = base();
    for (let i = 0; i < 3; i++) await book(owner, await shopCode(), win(0, 2, b));
    const fourth = await shopCode();
    const oneMinute = { startsAt: iso(b + 2 * HOUR - MIN), endsAt: iso(b + 4 * HOUR) };
    expect(await messageOf(() => book(owner, fourth, oneMinute))).toBe(FEATURED_MESSAGES.full());
    // Touching: the end is exclusive, so [0,2) and [2,4) share no instant.
    expect((await book(owner, fourth, win(2, 4, b))).slotId).toBeTruthy();

    // A staircase: [10,12) [11,13) [12,14) never has more than 2 at once, so [10,14) fits.
    await db().delete(featuredSlots);
    await book(owner, await shopCode(), win(10, 12, b));
    await book(owner, await shopCode(), win(11, 13, b));
    await book(owner, await shopCode(), win(12, 14, b));
    expect((await book(finance, await shopCode(), win(10, 14, b))).slotId).toBeTruthy();
    // …and now [11,12) holds 3, so a fifth there is refused.
    expect(await codeOf(() => book(owner, fourth, { ...win(11, 12, b) }))).toBe("CONFLICT");
  });

  it("[P3-13] one shop holds one slot at a time; back to back is allowed", async () => {
    const shop = await shopCode();
    const b = base();
    await book(owner, shop, win(0, 3, b));
    expect(await messageOf(() => book(finance, shop, win(2, 5, b)))).toBe(
      FEATURED_MESSAGES.shopOverlap,
    );
    expect((await book(finance, shop, win(3, 5, b))).slotId).toBeTruthy();
  });

  it("[P3-13] a booking is audited and books once per form (request id)", async () => {
    const shop = await shopCode();
    const input = { shopCode: shop.code, ...win(0, 2), requestId: newId() };
    const first = await createSlot(owner, input, IP);
    const again = await createSlot(owner, input, IP);
    expect(again).toEqual(first);
    expect(await db().select().from(featuredSlots)).toHaveLength(1);
    const audits = await auditsOf(first.slotId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "featured_slot.create",
      entity: "featured_slot",
      actorId: owner.userId,
      meta: { shopId: shop.id, startsAt: input.startsAt, endsAt: input.endsAt },
    });
  });

  it("[P3-13] the window rules: 1 hour to 92 days, start not in the past and at most a year ahead, unknown code", async () => {
    const shop = await shopCode();
    const now = Date.now();
    const cases: [string, { startsAt: string; endsAt: string }][] = [
      [FEATURED_MESSAGES.tooShort, win(0, 0.5)],
      [FEATURED_MESSAGES.tooLong, win(0, 92 * 24 + 1)],
      [FEATURED_MESSAGES.startPast, { startsAt: iso(now - HOUR), endsAt: iso(now + HOUR) }],
      [
        FEATURED_MESSAGES.startTooFar,
        { startsAt: iso(now + 367 * DAY), endsAt: iso(now + 368 * DAY) },
      ],
      [FEATURED_MESSAGES.endBeforeStart, win(2, 1)],
    ];
    for (const [message, w] of cases)
      expect(await messageOf(() => book(owner, shop, w))).toBe(message);
    expect((await book(owner, shop, win(0, 92 * 24))).slotId).toBeTruthy();
    expect(await messageOf(() => book(owner, { code: "ZZZZZZ" }, win(0, 2)))).toBe(
      FEATURED_MESSAGES.noShop,
    );
  });
});

describe("[P3-13] booking edges", () => {
  it("[P3-13] a double submit of one form at the same moment books once and both answers name that slot", async () => {
    const shop = await shopCode();
    const input = { shopCode: shop.code, ...win(0, 2), requestId: newId() };
    const [a, b] = await Promise.all([createSlot(owner, input, IP), createSlot(owner, input, IP)]);
    expect(b).toEqual(a);
    expect(await db().select().from(featuredSlots)).toHaveLength(1);
    expect(await auditsOf(a.slotId)).toHaveLength(1);
  });

  it("[P3-13] a malformed shop code is refused on its field; moving a slot to its own window changes nothing", async () => {
    expect(await messageOf(() => book(owner, { code: "!!" }, win(0, 2)))).toBe(
      FEATURED_MESSAGES.noShop,
    );
    const b = base();
    const { slotId } = await book(owner, await shopCode(), win(0, 2, b));
    await editSlot(owner, { slotId, ...win(0, 2, b) }, IP);
    expect((await auditsOf(slotId)).map((a) => a.action)).toEqual(["featured_slot.create"]);
  });
});

describe("[P3-13] plan states (C-142)", () => {
  it("[P3-13] restricted, suspended, closed and pending shops are refused; lapsed by date too; grace and expiring are allowed", async () => {
    for (const status of ["restricted", "suspended", "closed", "pending"] as const) {
      const shop = await shopCode(status);
      expect(await codeOf(() => book(owner, shop, win(0, 2))), status).toBe("VALIDATION");
    }
    const today = londonDate(new Date());
    // Stored active, but the plan lapsed 10 days ago: restricted in effect before the 07:00 job stores it.
    const lapsed = await shopCode();
    await setShopPlan(lapsed.id, { type: "monthly", expiresOn: addDays(today, -10) });
    expect(await messageOf(() => book(owner, lapsed, win(0, 2)))).toBe(
      FEATURED_MESSAGES.notAllowed("restricted (its plan has lapsed)"),
    );
    const grace = await shopCode();
    await setShopPlan(grace.id, { type: "monthly", expiresOn: addDays(today, -3) });
    expect((await book(owner, grace, win(0, 2))).slotId).toBeTruthy();
    const expiring = await shopCode();
    await setShopPlan(expiring.id, { type: "monthly", expiresOn: addDays(today, 5) });
    expect((await book(owner, expiring, win(2, 4))).slotId).toBeTruthy();
  });

  it("[P3-13] a slot of a shop that became suspended can't be moved, and is hidden from the feed at once (C-138)", async () => {
    const shop = await makeShop();
    const offerId = await makeOffer(shop.id, {
      startsAt: new Date(Date.now() - DAY),
      endsAt: new Date(Date.now() + 5 * DAY),
    });
    const slotId = await rawSlot(shop.id, new Date(Date.now() - HOUR), new Date(Date.now() + DAY));
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    const customer = mintCustomerScope({ userId: u.id });
    await bumpOffersFeed();
    for (const viewer of [null, customer])
      expect((await loadFeatured(viewer, ["GB"])).map((c) => c.id)).toContain(offerId);

    await suspendShop(owner, {
      shopId: shop.id,
      reason: "Repeated complaints from customers",
      ip: IP,
    });
    await bumpOffersFeed(); // what the suspend action does after its commit
    for (const viewer of [null, customer])
      expect((await loadFeatured(viewer, ["GB"])).map((c) => c.id)).not.toContain(offerId);
    const row = await slotRow(slotId);
    expect(
      await messageOf(() =>
        editSlot(
          owner,
          { slotId, startsAt: row.startsAt.toISOString(), endsAt: iso(Date.now() + 2 * DAY) },
          IP,
        ),
      ),
    ).toBe(FEATURED_MESSAGES.notAllowed("suspended"));
  });
});

describe("[P3-13] move, cancel, payment", () => {
  it("[P3-13] cancelling a slot frees its room; a cancelled slot is kept and never changes", async () => {
    const b = base();
    const slots = [];
    for (let i = 0; i < 3; i++) slots.push(await book(owner, await shopCode(), win(0, 2, b)));
    const fourth = await shopCode();
    expect(await codeOf(() => book(owner, fourth, win(1, 3, b)))).toBe("CONFLICT");
    const gone = slots[0]?.slotId ?? "";
    await cancelSlot(finance, { slotId: gone }, IP);
    expect((await book(owner, fourth, win(1, 3, b))).slotId).toBeTruthy();
    expect((await slotRow(gone)).cancelledAt).not.toBeNull();
    expect(await messageOf(() => cancelSlot(owner, { slotId: gone }, IP))).toBe(
      FEATURED_MESSAGES.cancelled,
    );
    expect(await messageOf(() => editSlot(owner, { slotId: gone, ...win(5, 7, b) }, IP))).toBe(
      FEATURED_MESSAGES.cancelled,
    );
    expect((await auditsOf(gone)).map((a) => a.action)).toEqual([
      "featured_slot.create",
      "featured_slot.cancel",
    ]);
    const page = await readFeaturedPage(owner);
    expect(page.current.map((s) => s.id)).toContain(gone);
  });

  it("[P3-13] an upcoming slot moves under the same rules; a running one only by its end; an ended one not at all", async () => {
    const b = base();
    const { slotId } = await book(owner, await shopCode(), win(0, 2, b));
    await editSlot(finance, { slotId, ...win(1, 4, b) }, IP);
    expect((await slotRow(slotId)).endsAt.toISOString()).toBe(iso(b + 4 * HOUR));
    const update = (await auditsOf(slotId)).find((a) => a.action === "featured_slot.update");
    expect(update?.meta).toMatchObject({ to: win(1, 4, b) });
    // Moving into a full window is refused like a booking.
    for (let i = 0; i < 3; i++) await book(owner, await shopCode(), win(10, 12, b));
    expect(await messageOf(() => editSlot(owner, { slotId, ...win(10, 11, b) }, IP))).toBe(
      FEATURED_MESSAGES.full(),
    );

    const now = Date.now();
    const runningStart = new Date(now - HOUR);
    const running = await rawSlot((await makeShop()).id, runningStart, new Date(now + HOUR));
    expect(
      await messageOf(() =>
        editSlot(
          owner,
          { slotId: running, startsAt: iso(now + MIN), endsAt: iso(now + 3 * HOUR) },
          IP,
        ),
      ),
    ).toBe(FEATURED_MESSAGES.startLocked);
    await editSlot(
      owner,
      { slotId: running, startsAt: runningStart.toISOString(), endsAt: iso(now + 3 * HOUR) },
      IP,
    );
    expect((await slotRow(running)).endsAt.toISOString()).toBe(iso(now + 3 * HOUR));

    const ended = await rawSlot(
      (await makeShop()).id,
      new Date(now - 3 * HOUR),
      new Date(now - HOUR),
    );
    expect(await messageOf(() => editSlot(owner, { slotId: ended, ...win(0, 2, b) }, IP))).toBe(
      FEATURED_MESSAGES.ended,
    );
    expect(await messageOf(() => cancelSlot(owner, { slotId: ended }, IP))).toBe(
      FEATURED_MESSAGES.ended,
    );
    expect(await codeOf(() => cancelSlot(owner, { slotId: newId() }, IP))).toBe("NOT_FOUND");
  });

  it("[P3-13] a slot's payment is recorded once and audited without its reference", async () => {
    const { slotId } = await book(owner, await shopCode(), win(0, 2));
    const paidOn = londonDate(new Date());
    const payment = {
      amountPence: 4900,
      method: "bank_transfer" as const,
      reference: "FEAT 12",
      paidOn,
    };
    await recordSlotPayment(finance, { slotId, payment }, IP);
    const row = await slotRow(slotId);
    expect(row).toMatchObject({
      amountPence: 4900,
      paymentMethod: "bank_transfer",
      paymentReference: "FEAT 12",
      paidOn,
    });
    expect(row.paymentRecordedAt).not.toBeNull();
    expect(
      await messageOf(() =>
        recordSlotPayment(owner, { slotId, payment: { ...payment, amountPence: 1 } }, IP),
      ),
    ).toBe(PAYMENT_MESSAGES.already);
    const audits = (await auditsOf(slotId)).filter((a) => a.action === "featured_slot.payment");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "featured_slot.payment",
      entity: "featured_slot",
      actorId: finance.userId,
      meta: { amountPence: 4900, method: "bank_transfer", paidOn, hasReference: true },
    });
    expect(JSON.stringify(audits[0]?.meta)).not.toContain("FEAT 12");

    // An ended slot can still be paid (the money may come later); a cancelled one can't.
    const now = Date.now();
    const ended = await rawSlot(
      (await makeShop()).id,
      new Date(now - 3 * HOUR),
      new Date(now - HOUR),
    );
    await recordSlotPayment(owner, { slotId: ended, payment }, IP);
    const { slotId: dropped } = await book(owner, await shopCode(), win(5, 7));
    await cancelSlot(owner, { slotId: dropped }, IP);
    expect(await messageOf(() => recordSlotPayment(owner, { slotId: dropped, payment }, IP))).toBe(
      FEATURED_MESSAGES.cancelled,
    );
    // A paid day in the future is refused (the plans' rule).
    expect(
      await codeOf(() =>
        recordSlotPayment(
          owner,
          { slotId: dropped, payment: { ...payment, paidOn: addDays(paidOn, 2) } },
          IP,
        ),
      ),
    ).toBe("VALIDATION");
  });

  it("[P3-13] a slot across the late-October and late-March clock changes keeps its exact instants", async () => {
    // A fixed clock, so the dates stay inside the "a year ahead" rule whenever this runs.
    const now = new Date("2027-03-01T12:00:00Z");
    const shop = await shopCode();
    // BST → GMT on 31 Oct 2027: 22:00 BST to 02:00 GMT is 5 hours.
    const autumn = await book(
      owner,
      shop,
      { startsAt: "2027-10-30T22:00:00+01:00", endsAt: "2027-10-31T02:00:00+00:00" },
      now,
    );
    const a = await slotRow(autumn.slotId);
    expect(a.endsAt.getTime() - a.startsAt.getTime()).toBe(5 * HOUR);
    // GMT → BST on 28 Mar 2027: 00:30 GMT to 02:30 BST is one hour, the shortest slot.
    const spring = await book(
      owner,
      shop,
      { startsAt: "2027-03-28T00:30:00+00:00", endsAt: "2027-03-28T02:30:00+01:00" },
      now,
    );
    const s = await slotRow(spring.slotId);
    expect(s.endsAt.getTime() - s.startsAt.getTime()).toBe(HOUR);
    // Three slots over the October change; a fourth touching the end at 02:00 GMT fits, one minute earlier doesn't.
    for (let i = 0; i < 2; i++)
      await book(
        owner,
        await shopCode(),
        { startsAt: "2027-10-30T23:00:00+01:00", endsAt: "2027-10-31T02:00:00+00:00" },
        now,
      );
    const other = await shopCode();
    expect(
      await codeOf(() =>
        book(
          owner,
          other,
          { startsAt: "2027-10-31T01:59:00+00:00", endsAt: "2027-10-31T04:00:00+00:00" },
          now,
        ),
      ),
    ).toBe("CONFLICT");
    expect(
      (
        await book(
          owner,
          other,
          { startsAt: "2027-10-31T02:00:00+00:00", endsAt: "2027-10-31T04:00:00+00:00" },
          now,
        )
      ).slotId,
    ).toBeTruthy();
  });
});

describe("[P3-13] migration 0091's guard and walls, straight against the database (C-202)", () => {
  const insert = (scope: AdminScope, shopId: string, startsAt: string, endsAt: string) =>
    withScope(scope, (q) =>
      q.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
                    VALUES (${newId()}, ${shopId}, ${startsAt}::timestamptz, ${endsAt}::timestamptz)`),
    );

  it("[P3-13] direct SQL can't add a 4th slot, a second slot of a shop, or a slot of an inactive shop", async () => {
    const b = base();
    const shops = [await shopCode(), await shopCode(), await shopCode(), await shopCode()];
    for (const s of shops.slice(0, 3)) {
      const w = win(0, 2, b);
      expect(await pgOf(() => insert(owner, s.id, w.startsAt, w.endsAt))).toEqual({});
    }
    const w = win(1, 3, b);
    expect(await pgOf(() => insert(finance, shops[3]?.id ?? "", w.startsAt, w.endsAt))).toEqual({
      code: "23514",
      constraint: "featured_slots_max",
    });
    expect(
      await pgOf(() => insert(owner, shops[0]?.id ?? "", iso(b + HOUR), iso(b + 5 * HOUR))),
    ).toEqual({
      code: "23514",
      constraint: "featured_slots_shop_overlap",
    });
    const suspended = await shopCode("suspended");
    const later = win(20, 22, b);
    expect(await pgOf(() => insert(owner, suspended.id, later.startsAt, later.endsAt))).toEqual({
      code: "23514",
      constraint: "featured_slots_shop_state",
    });
  });

  it("[P3-13] the guard's refusals reach the admin in words; any other database error passes through", async () => {
    const errOf = async (run: () => Promise<unknown>): Promise<unknown> => {
      try {
        await run();
      } catch (err) {
        return err;
      }
      throw new Error("expected a refusal");
    };
    const b = base();
    const shops = [await shopCode(), await shopCode(), await shopCode(), await shopCode()];
    for (const s of shops.slice(0, 3))
      await insert(owner, s.id, win(0, 2, b).startsAt, win(0, 2, b).endsAt);
    const full = guardError(
      await errOf(() =>
        insert(owner, shops[3]?.id ?? "", win(1, 3, b).startsAt, win(1, 3, b).endsAt),
      ),
    );
    expect(full).toMatchObject({ code: "CONFLICT", message: FEATURED_MESSAGES.full() });
    const twice = guardError(
      await errOf(() => insert(owner, shops[0]?.id ?? "", iso(b + HOUR), iso(b + 5 * HOUR))),
    );
    expect(twice).toMatchObject({ code: "CONFLICT", message: FEATURED_MESSAGES.shopOverlap });
    const closed = await shopCode("closed");
    const state = guardError(
      await errOf(() => insert(owner, closed.id, win(20, 22, b).startsAt, win(20, 22, b).endsAt)),
    );
    expect(state).toMatchObject({
      code: "VALIDATION",
      message: FEATURED_MESSAGES.notAllowed("not active"),
    });
    // A table CHECK of its own (the end before the start) is not the guard's.
    const plain = await shopCode();
    const other = await errOf(() =>
      insert(owner, plain.id, win(32, 30, b).startsAt, win(32, 30, b).endsAt),
    );
    expect(other).toBeTruthy();
    expect(guardError(other)).toBeNull();
    expect(guardError(new Error("boom"))).toBeNull();
  });

  it("[P3-13] two direct inserts racing for the 4th place: the guard's lock lets exactly one in", async () => {
    const b = base();
    for (let i = 0; i < 2; i++) {
      const s = await shopCode();
      const w = win(0, 4, b);
      await insert(owner, s.id, w.startsAt, w.endsAt);
    }
    const [c, d] = [await shopCode(), await shopCode()];
    const w = win(1, 3, b);
    const results = await Promise.all([
      pgOf(() => insert(owner, c.id, w.startsAt, w.endsAt)),
      pgOf(() => insert(finance, d.id, w.startsAt, w.endsAt)),
    ]);
    expect(results.filter((r) => r.code === undefined)).toHaveLength(1);
    expect(results.filter((r) => r.constraint === "featured_slots_max")).toHaveLength(1);
  });

  it("[P3-13] a recorded payment, a cancelled slot and a running slot's start never change; REPEATABLE READ is refused", async () => {
    const shop = await shopCode();
    const { slotId } = await book(owner, shop, win(0, 2));
    const paidOn = londonDate(new Date());
    await recordSlotPayment(
      owner,
      { slotId, payment: { amountPence: 900, method: "cash", reference: null, paidOn } },
      IP,
    );
    const update = (scope: AdminScope, set: ReturnType<typeof sql>) =>
      pgOf(() =>
        withScope(scope, (q) =>
          q.execute(sql`UPDATE featured_slots SET ${set} WHERE id = ${slotId}`),
        ),
      );
    expect((await update(finance, sql`amount_pence = 1`)).code).toBe("42501");
    expect((await update(finance, sql`shop_id = ${(await makeShop()).id}`)).code).toBe("42501");
    await cancelSlot(owner, { slotId }, IP);
    expect((await update(owner, sql`ends_at = ends_at + interval '1 hour'`)).code).toBe("42501");
    expect((await update(owner, sql`cancelled_at = NULL`)).code).toBe("42501");

    const now = Date.now();
    const running = await rawSlot(
      (await makeShop()).id,
      new Date(now - HOUR),
      new Date(now + HOUR),
    );
    expect(
      (
        await pgOf(() =>
          withScope(owner, (q) =>
            q.execute(
              sql`UPDATE featured_slots SET starts_at = starts_at + interval '1 minute' WHERE id = ${running}`,
            ),
          ),
        )
      ).code,
    ).toBe("42501");
    // A new slot is booked uncancelled and unpaid; no DELETE on the web.
    const w = win(30, 32);
    expect(
      (
        await pgOf(() =>
          withScope(owner, (q) =>
            q.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at, cancelled_at)
                          VALUES (${newId()}, ${shop.id}, ${w.startsAt}::timestamptz, ${w.endsAt}::timestamptz, now())`),
          ),
        )
      ).code,
    ).toBe("42501");
    expect(
      (
        await pgOf(() =>
          withScope(owner, (q) => q.execute(sql`DELETE FROM featured_slots WHERE id = ${running}`)),
        )
      ).code,
    ).toBe("42501");
    // A booking under REPEATABLE READ could miss a commit made while it waited for the lock.
    expect(
      (
        await pgOf(() =>
          db().transaction(
            (tx) =>
              tx.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
                             VALUES (${newId()}, ${shop.id}, ${w.startsAt}::timestamptz, ${w.endsAt}::timestamptz)`),
            { isolationLevel: "repeatable read" },
          ),
        )
      ).code,
    ).toBe("42501");
  });

  it("[P3-13] support, moderators and shop teams can neither read nor write slots", async () => {
    const shop = await shopCode();
    await book(owner, shop, win(0, 2));
    const w = win(4, 6);
    for (const role of ["support", "moderator"] as const) {
      const scope = await admin(role);
      const seen = await withScope(scope, (q) =>
        q.select({ id: featuredSlots.id }).from(featuredSlots),
      );
      expect(seen).toEqual([]);
      expect((await pgOf(() => insert(scope, shop.id, w.startsAt, w.endsAt))).code).toBe("42501");
      expect(await codeOf(() => readFeaturedPage(scope))).toBe("FORBIDDEN");
      expect(await codeOf(() => book(scope, shop, w))).toBe("FORBIDDEN");
    }
  });
});

describe("[IC-2] three places per country (migration 0162)", () => {
  const shopIn = async (country: CountryCode) => {
    const shop = await makeShop({ country });
    return { id: shop.id, code: shop.shopCode };
  };
  const insert = (scope: AdminScope, shopId: string, w: { startsAt: string; endsAt: string }) =>
    withScope(scope, (q) =>
      q.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
                    VALUES (${newId()}, ${shopId}, ${w.startsAt}::timestamptz, ${w.endsAt}::timestamptz)`),
    );

  it("[IC-2] three UK slots leave Saudi Arabia its own three; the 4th of either country is refused in words", async () => {
    const b = base();
    for (let i = 0; i < 3; i++) await book(owner, await shopIn("GB"), win(0, 4, b));
    for (let i = 0; i < 3; i++) await book(finance, await shopIn("SA"), win(0, 4, b));
    expect(await messageOf(async () => book(owner, await shopIn("GB"), win(1, 3, b)))).toBe(
      FEATURED_MESSAGES.full(),
    );
    const refused = await messageOf(async () => book(owner, await shopIn("SA"), win(1, 3, b)));
    expect(refused).toBe(FEATURED_MESSAGES.full("SA"));
    expect(refused).toContain("Saudi Arabia");
    // One shop still holds one slot at a time, and a move into a full window counts its own country only.
    const pk = await shopIn("PK");
    const { slotId } = await book(owner, pk, win(10, 12, b));
    expect(await messageOf(() => book(owner, pk, win(11, 13, b)))).toBe(
      FEATURED_MESSAGES.shopOverlap,
    );
    await editSlot(owner, { slotId, ...win(1, 3, b) }, IP);
    const late = await book(owner, await shopIn("SA"), win(10, 12, b));
    expect(
      await messageOf(() => editSlot(owner, { slotId: late.slotId, ...win(1, 3, b) }, IP)),
    ).toBe(FEATURED_MESSAGES.full("SA"));
  });

  it("[IC-2] the trigger alone counts per country, at a later start inside the window too", async () => {
    const b = base();
    const max = { code: "23514", constraint: "featured_slots_max" };
    for (const country of ["GB", "SA"] as const) {
      for (let i = 0; i < 3; i++) {
        const shop = await shopIn(country);
        expect(await pgOf(() => insert(owner, shop.id, win(2, 4, b)))).toEqual({});
      }
    }
    for (const country of ["GB", "SA"] as const) {
      const fourth = await shopIn(country);
      expect(await pgOf(() => insert(finance, fourth.id, win(0, 3, b)))).toEqual(max);
      expect(await pgOf(() => insert(finance, fourth.id, win(3, 5, b)))).toEqual(max);
    }
    const india = await shopIn("IN");
    expect(await pgOf(() => insert(finance, india.id, win(0, 3, b)))).toEqual({});
  });

  it("[IC-2] two admins booking a country's last place at once: exactly one succeeds, by the service and by the trigger alone", async () => {
    const b = base();
    for (let i = 0; i < 3; i++) await book(owner, await shopIn("GB"), win(0, 40, b));
    for (let i = 0; i < 2; i++) await book(owner, await shopIn("SA"), win(0, 40, b));
    const [c, d, e, f] = [
      await shopIn("SA"),
      await shopIn("SA"),
      await shopIn("SA"),
      await shopIn("SA"),
    ];
    const service = await Promise.allSettled([
      book(owner, c, win(0, 4, b)),
      book(finance, d, win(1, 5, b)),
    ]);
    expect(service.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = service.find((r) => r.status === "rejected");
    expect(isAppError(lost?.reason) && lost.reason.message).toBe(FEATURED_MESSAGES.full("SA"));
    const direct = await Promise.all([
      pgOf(() => insert(owner, e.id, win(20, 24, b))),
      pgOf(() => insert(finance, f.id, win(21, 25, b))),
    ]);
    expect(direct.filter((r) => r.code === undefined)).toHaveLength(1);
    expect(direct.filter((r) => r.constraint === "featured_slots_max")).toHaveLength(1);
  });

  it("[IC-2] 0162 changes no slot (booked, running, paid, cancelled, ended) and keeps the guard's rights", async () => {
    const now = Date.now();
    const at = (h: number): Date => new Date(now + h * HOUR);
    await book(owner, await shopIn("GB"), win(0, 2));
    await rawSlot((await shopIn("SA")).id, at(-2), at(5));
    await rawSlot((await shopIn("PK")).id, at(-9), at(-5));
    const paid = await book(owner, await shopIn("GB"), win(0, 2));
    await recordSlotPayment(
      finance,
      {
        slotId: paid.slotId,
        payment: {
          amountPence: 12_000,
          method: "cash",
          reference: null,
          paidOn: londonDate(new Date()),
        },
      },
      IP,
    );
    const cancelled = await book(owner, await shopIn("IN"), win(0, 2));
    await cancelSlot(owner, { slotId: cancelled.slotId }, IP);
    const rows = (q: Executor) => q.select().from(featuredSlots).orderBy(asc(featuredSlots.id));
    const guard = async (q: Executor) => {
      const [row] = [
        ...(await q.execute(sql`
          SELECT p.prosecdef AS secdef, p.proconfig AS config, pg_get_userbyid(p.proowner) AS owner,
                 ARRAY(SELECT a.grantee::regrole::text
                         FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                        WHERE a.grantee <> p.proowner ORDER BY 1) AS grants
            FROM pg_proc p WHERE p.oid = 'public.featured_slots_guard()'::regprocedure`)),
      ];
      return row;
    };
    const before = { rows: await rows(db()), guard: await guard(db()) };
    expect(before.rows).toHaveLength(5);
    expect(before.guard).toMatchObject({
      secdef: false,
      config: ["search_path=pg_catalog, public, pg_temp"],
      grants: [],
    });
    const file = readFileSync("drizzle/0162_ic_2_featured_per_country.sql", "utf8");
    // Rolled back: committed, 0162's older guard would stay in this worker's database for every later file (KI-295).
    const undo = new Error("undo the replay");
    const replay = db().transaction(async (tx) => {
      for (const statement of file.split("--> statement-breakpoint"))
        await tx.execute(sql.raw(statement));
      expect({ rows: await rows(tx), guard: await guard(tx) }).toEqual(before);
      throw undo;
    });
    await expect(replay).rejects.toBe(undo);
  });
});
