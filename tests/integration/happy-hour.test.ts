import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import {
  HAPPY_HOUR_MESSAGES,
  type HappyHours,
  type HappyHourWindow,
  happyHourAt,
  NO_HAPPY_HOURS,
  weekdayOf,
} from "@/lib/loyalty/happy-hour";
import { TEMPLATES } from "@/lib/loyalty/programme";
import { londonDate, londonWall } from "@/lib/time";
import { mintCustomerScope, mintShopScope, type ShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import type { memberships } from "@/server/db/schema";
import { ledgerEntries, loyaltyPrograms, pointRequests, shops } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import { insertProgrammeVersion, listProgrammeVersions } from "@/server/repos/loyalty";
import { approveRequest } from "@/server/services/approvals";
import {
  HAPPY_HOUR_NEEDS_PROGRAMME,
  saveHappyHours,
  saveProgramme,
  STALE_PROGRAMME,
} from "@/server/services/loyalty-programme";
import { loadOfferDetail, loadShopOffers } from "@/server/services/offers-feed";
import { scanAward } from "@/server/services/scan-awards";
import {
  makeCustomerProfile,
  makeMembership,
  makeOffer,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * P3-09 happy hour gold (PRODUCT §6, §10): the windows as part of the versioned programme (save, stale forms,
 * validation, the CHECK and RLS walls) and the multiplier the engine gets at a request's server `requested_at`,
 * through approvals and scan awards, against the real database.
 */

const MINUTE = 60_000;
const BASE = TEMPLATES.restaurant.rules; // per £1: 10 gold per £1

const hhmm = (wallMs: number): string => new Date(wallMs).toISOString().slice(11, 16);

/**
 * A recent request time on a whole minute whose London wall clock is clear of midnight (so a window can end a
 * minute after it on the same day), with the window helpers for it. Approvals use the database clock, so the
 * request must be recent (24 h expiry) and the window is built around it.
 */
function recentRequestTime(): {
  at: Date;
  day: HappyHourWindow["day"];
  wall: string;
  wallMs: number;
} {
  // Clear of midnight and of the 01:00–03:00 clock-change hours; one of the three is always (≤ 4 h back).
  for (const back of [6, 15, 240]) {
    const at = new Date(Math.floor((Date.now() - back * MINUTE) / MINUTE) * MINUTE);
    const wallMs = londonWall(at.getTime());
    const mins = new Date(wallMs).getUTCHours() * 60 + new Date(wallMs).getUTCMinutes();
    if (mins >= 3 * 60 && mins <= 23 * 60 + 57)
      return { at, day: weekdayOf(londonDate(at)), wall: hhmm(wallMs), wallMs };
  }
  throw new Error("unreachable: one of the three times is between 03:00 and 23:57");
}

const hours = (windows: HappyHourWindow[], extra: Partial<HappyHours> = {}): HappyHours => ({
  ...NO_HAPPY_HOURS,
  windows,
  ...extra,
});

async function world(happyHours?: HappyHours) {
  const [shop, ownerUser, stafferUser, customer] = await Promise.all([
    makeShop({ status: "active" }),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shop.id, ownerUser.id, "owner"),
    makeStaff(shop.id, stafferUser.id, "staff"),
    makeProgramme(shop.id, 10_000, { ...BASE, ...(happyHours ? { happyHours } : {}) }),
  ]);
  const card = await makeCustomerProfile(customer.id, { fullName: "Ana Pereira" });
  const member = await makeMembership(customer.id, shop.id);
  return {
    shop,
    member,
    memberId: card.memberId,
    owner: mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" }),
    staff: mintShopScope({ userId: stafferUser.id, shopId: shop.id, role: "staff" }),
  };
}

const save = (scope: ShopScope, baseVersion: number, happyHours: HappyHours, now = new Date()) =>
  transaction(scope, (tx) => saveHappyHours(scope, { baseVersion, happyHours }, tx, now));

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error("expected a failure");
}

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function pendingRequest(m: typeof memberships.$inferSelect, requestedAt: Date) {
  const [row] = await db()
    .insert(pointRequests)
    .values({
      membershipId: m.id,
      userId: m.userId,
      shopId: m.shopId,
      idempotencyKey: newId(),
      requestedAt,
    })
    .returning();
  if (!row) throw new Error("no request");
  return row;
}

const earnOf = async (requestId: string) => {
  const [row] = await db()
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.requestId, requestId), eq(ledgerEntries.type, "earn")));
  return row;
};

const FRIDAY_3_TO_5 = { day: 5, start: "15:00", end: "17:00", percent: 200 } as const;

describe("[P3-09] saving happy hours as a programme version", () => {
  it("[P3-09] the owner saves windows: a new version with the same rules, the windows in force from now", async () => {
    const { owner } = await world();
    const before = await listProgrammeVersions(owner);
    const r = await save(owner, 1, hours([FRIDAY_3_TO_5]));
    expect(r).toMatchObject({
      kind: "saved",
      version: 2,
      change: "Happy hour: none → Fri 3pm–5pm · 2×",
    });
    const after = await listProgrammeVersions(owner);
    expect(after).toHaveLength(2);
    const v2 = after[1];
    expect(v2?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
    expect({
      ...v2,
      id: "",
      version: 0,
      activeFrom: null,
      rewardsFrom: null,
      createdAt: null,
      happyHours: null,
    }).toEqual({
      ...before[0],
      id: "",
      version: 0,
      activeFrom: null,
      rewardsFrom: null,
      createdAt: null,
      happyHours: null,
    });
  });

  it("[P3-09] the same windows (in any order) create no version", async () => {
    const two = [FRIDAY_3_TO_5, { day: 6, start: "10:00", end: "11:00", percent: 150 } as const];
    const { owner } = await world(hours(two));
    expect(await save(owner, 1, hours([...two].reverse()))).toEqual({
      kind: "unchanged",
      version: 1,
    });
    expect(await listProgrammeVersions(owner)).toHaveLength(1);
  });

  it("[P3-09] pausing is a change; the windows are kept", async () => {
    const { owner } = await world(hours([FRIDAY_3_TO_5]));
    expect(await save(owner, 1, hours([FRIDAY_3_TO_5], { paused: true }))).toMatchObject({
      kind: "saved",
      change: "Happy hour paused",
    });
    expect((await listProgrammeVersions(owner))[1]?.happyHours?.windows).toHaveLength(1);
  });

  it("[P3-09] overlapping windows, an end before the start and a 4th window on a day are refused, field by field", async () => {
    const { owner } = await world();
    const overlap = await failure(() =>
      save(
        owner,
        1,
        hours([FRIDAY_3_TO_5, { day: 5, start: "16:00", end: "18:00", percent: 150 }]),
      ),
    );
    expect(overlap.code).toBe("VALIDATION");
    expect(overlap.fieldErrors?.["windows.1.start"]).toEqual([
      HAPPY_HOUR_MESSAGES.overlap(FRIDAY_3_TO_5),
    ]);
    const backwards = await failure(() =>
      save(owner, 1, hours([{ day: 5, start: "22:00", end: "02:00", percent: 200 }])),
    );
    expect(backwards.fieldErrors?.["windows.0.end"]).toEqual([HAPPY_HOUR_MESSAGES.endBeforeStart]);
    const four = await failure(() =>
      save(
        owner,
        1,
        hours(
          ["08:00", "10:00", "12:00", "14:00"].map((start, i) => ({
            day: 2 as const,
            start,
            end: `${String(9 + i * 2).padStart(2, "0")}:00`,
            percent: 150 as const,
          })),
        ),
      ),
    );
    expect(four.fieldErrors?.["windows.3.day"]).toEqual([HAPPY_HOUR_MESSAGES.perDay]);
    // Touching ends are fine.
    expect(
      await save(
        owner,
        1,
        hours([FRIDAY_3_TO_5, { day: 5, start: "17:00", end: "18:00", percent: 150 }]),
      ),
    ).toMatchObject({ kind: "saved" });
  });

  it("[P3-09] a stale form, no programme and staff are refused", async () => {
    const { owner, staff } = await world();
    await save(owner, 1, hours([FRIDAY_3_TO_5]));
    expect((await failure(() => save(owner, 1, NO_HAPPY_HOURS))).message).toBe(STALE_PROGRAMME);
    expect((await failure(() => save(staff, 2, NO_HAPPY_HOURS))).code).toBe("FORBIDDEN");

    const [shop, ownerUser] = await Promise.all([makeShop({ status: "active" }), makeUser()]);
    await makeStaff(shop.id, ownerUser.id, "owner");
    const bare = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    expect((await failure(() => save(bare, 0, hours([FRIDAY_3_TO_5])))).message).toBe(
      HAPPY_HOUR_NEEDS_PROGRAMME,
    );
  });

  it("[P3-09] read-only while the plan is restricted (P2-10 dashboard-edit)", async () => {
    const { shop, owner } = await world();
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    expect((await failure(() => save(owner, 1, hours([FRIDAY_3_TO_5])))).code).toBe(
      "PLAN_RESTRICTED",
    );
  });

  it("[P3-09] a programme save keeps the happy hours; a happy-hour save keeps a pending rewards notice", async () => {
    const { owner } = await world(hours([FRIDAY_3_TO_5]));
    const now = new Date();
    const r = await transaction(owner, (tx) =>
      saveProgramme(
        owner,
        { baseVersion: 1, rules: { ...BASE, mainReward: { text: "Free dessert" } } },
        tx,
        now,
      ),
    );
    expect(r.kind).toBe("saved");
    const v2 = (await listProgrammeVersions(owner))[1];
    expect(v2?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
    expect(v2 && v2.rewardsFrom.getTime() > now.getTime()).toBe(true); // 14 days' notice

    await save(
      owner,
      2,
      hours([FRIDAY_3_TO_5], { notify: true }),
      new Date(now.getTime() + MINUTE),
    );
    const v3 = (await listProgrammeVersions(owner))[2];
    expect(v3?.mainReward.text).toBe("Free dessert");
    expect(v3?.rewardsFrom.toISOString()).toBe(v2?.rewardsFrom.toISOString()); // notice not restarted
  });
});

describe("[P3-09] database walls", () => {
  it("[P3-09] the CHECK refuses a bad window shape whoever inserts", async () => {
    const { owner } = await world();
    const bad: unknown[] = [
      { ...NO_HAPPY_HOURS, windows: [{ ...FRIDAY_3_TO_5, end: "14:00" }] },
      { ...NO_HAPPY_HOURS, windows: [{ ...FRIDAY_3_TO_5, percent: 250 }] },
      { ...NO_HAPPY_HOURS, windows: [{ ...FRIDAY_3_TO_5, day: 0 }] },
      { ...NO_HAPPY_HOURS, windows: [{ day: 5, start: "15:00", percent: 200 }] },
      { paused: false, windows: [] },
    ];
    for (const happyHours of bad) {
      const code = await pgCode(() =>
        transaction(owner, (tx) =>
          insertProgrammeVersion(owner, tx, {
            version: 2,
            rules: BASE,
            happyHours: happyHours as HappyHours,
            activeFrom: new Date(),
            rewardsFrom: new Date(),
          }),
        ),
      );
      expect(code, JSON.stringify(happyHours)).toBe("23514");
    }
  });

  it("[P3-09] staff can't insert a version with happy hours (RLS)", async () => {
    const { staff } = await world();
    const code = await pgCode(() =>
      transaction(staff, (tx) =>
        insertProgrammeVersion(staff, tx, {
          version: 2,
          rules: BASE,
          happyHours: hours([FRIDAY_3_TO_5]),
          activeFrom: new Date(),
          rewardsFrom: new Date(),
        }),
      ),
    );
    expect(code).toBe("42501");
  });

  it("[P3-09] versions stay immutable: the column can't be updated", async () => {
    const { shop } = await world();
    const code = await pgCode(() =>
      db()
        .update(loyaltyPrograms)
        .set({ happyHours: hours([FRIDAY_3_TO_5]) })
        .where(eq(loyaltyPrograms.shopId, shop.id)),
    );
    expect(code).toBeDefined();
  });
});

describe("[P3-09] the multiplier at the request's server time (journey 7, engine side)", () => {
  it("[P3-09] a request made a minute before the end, approved after it, gets the multiplier", async () => {
    const t = recentRequestTime();
    const end = hhmm(t.wallMs + MINUTE);
    const { member, staff } = await world(
      hours([{ day: t.day, start: "00:00", end, percent: 200 }]),
    );
    const req = await pendingRequest(member, new Date(t.at.getTime() + 59_000)); // hh:mm:59, inside
    await transaction(staff, (tx) =>
      approveRequest(staff, { requestId: req.id, amountPence: 1_000 }, tx),
    );
    const earn = await earnOf(req.id);
    expect(earn?.points).toBe(200); // £10 × 10 gold × 2
    expect(earn?.ref).toMatchObject({ base: 100 }); // base before the multiplier, points after
  });

  it("[P3-09] a request at the end time exactly (hh:mm:00) doesn't", async () => {
    const t = recentRequestTime();
    const { member, staff } = await world(
      hours([{ day: t.day, start: "00:00", end: t.wall, percent: 200 }]),
    );
    const req = await pendingRequest(member, t.at);
    await transaction(staff, (tx) =>
      approveRequest(staff, { requestId: req.id, amountPence: 1_000 }, tx),
    );
    const earn = await earnOf(req.id);
    expect(earn?.points).toBe(100);
    expect(earn?.ref).toMatchObject({ base: 100 });
  });

  it("[P3-09] pausing after the request was made doesn't change its multiplier", async () => {
    const t = recentRequestTime();
    const end = hhmm(t.wallMs + MINUTE);
    const { member, owner } = await world(
      hours([{ day: t.day, start: "00:00", end, percent: 300 }]),
    );
    const req = await pendingRequest(member, new Date(t.at.getTime() + 30_000));
    await save(
      owner,
      1,
      hours([{ day: t.day, start: "00:00", end, percent: 300 }], { paused: true }),
    );
    await transaction(owner, (tx) =>
      approveRequest(owner, { requestId: req.id, amountPence: 1_000 }, tx),
    );
    expect((await earnOf(req.id))?.points).toBe(300);
  });

  it("[P3-09] a scan award is judged at its own time", async () => {
    const window = {
      day: weekdayOf(londonDate(new Date())),
      start: "00:00",
      end: "23:59",
      percent: 150,
    } as const;
    const w = await world(hours([window]));
    const r = await transaction(w.staff, (tx) =>
      scanAward(
        w.staff,
        { idempotencyKey: newId(), amountPence: 1_000, member: { memberId: w.memberId } },
        tx,
      ),
    );
    const [req] = await db()
      .select()
      .from(pointRequests)
      .where(eq(pointRequests.membershipId, w.member.id))
      .orderBy(asc(pointRequests.requestedAt));
    if (!req) throw new Error("no scan request");
    // Inside the window except in its last minute (23:59, which no window covers): the rule decides which.
    const inWindow = happyHourAt(
      [
        {
          version: 1,
          activeFrom: new Date(0),
          rewardsFrom: new Date(0),
          happyHours: hours([window]),
        },
      ],
      req.requestedAt,
    );
    expect(r).toMatchObject({ gold: inWindow ? 150 : 100 });
  });
});

describe("[P3-09] feed badges read the happy hours in force (shop_happy_hours)", () => {
  // 2032-01-02 is a Friday (GMT); its own year so no other suite's offers run then.
  const NOW = new Date("2032-01-02T16:00:00Z");
  const live = (shopId: string) =>
    makeOffer(shopId, {
      startsAt: new Date(NOW.getTime() - 86_400_000),
      endsAt: new Date(NOW.getTime() + 86_400_000),
    });

  it("[P3-09] visitors and customers get the shop's windows on its cards and its offer page", async () => {
    const { shop } = await world(hours([FRIDAY_3_TO_5]));
    const offerId = await live(shop.id);
    const [card] = await loadShopOffers(null, shop.id, NOW);
    expect(card?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
    const customer = mintCustomerScope({ userId: (await makeUser()).id });
    const [mine] = await loadShopOffers(customer, shop.id, NOW);
    expect(mine?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
    expect((await loadOfferDetail(null, offerId, NOW))?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
  });

  it("[P3-14] the offer page's 'More from' cards carry the shop's windows too (QA Q8)", async () => {
    const { shop } = await world(hours([FRIDAY_3_TO_5]));
    const offerId = await live(shop.id);
    await live(shop.id);
    const detail = await loadOfferDetail(null, offerId, NOW);
    expect(detail?.more).toHaveLength(1);
    expect(detail?.more[0]?.happyHours).toEqual(hours([FRIDAY_3_TO_5]));
  });

  it("[P3-09] paused or no windows travel as none; a restricted shop (still listed, still earning) keeps them", async () => {
    const paused = await world(hours([FRIDAY_3_TO_5], { paused: true }));
    await live(paused.shop.id);
    expect((await loadShopOffers(null, paused.shop.id, NOW))[0]?.happyHours).toBeNull();
    const none = await world();
    await live(none.shop.id);
    expect((await loadShopOffers(null, none.shop.id, NOW))[0]?.happyHours).toBeNull();
    const restricted = await world(hours([FRIDAY_3_TO_5]));
    await live(restricted.shop.id);
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, restricted.shop.id));
    expect((await loadShopOffers(null, restricted.shop.id, NOW))[0]?.happyHours).toEqual(
      hours([FRIDAY_3_TO_5]),
    );
  });

  it("[P3-09] the read is for visitors and customers only, at most 100 shops a call", async () => {
    const { shop, owner } = await world(hours([FRIDAY_3_TO_5]));
    const call = (scope: ShopScope | null, ids: string[]) =>
      pgCode(() =>
        transaction(scope ?? mintCustomerScope({ userId: newId() }), (tx) =>
          tx.execute(
            sql`SELECT * FROM public.shop_happy_hours(${`{${ids.join(",")}}`}::uuid[], now())`,
          ),
        ),
      );
    expect(await call(owner, [shop.id])).toBe("42501");
    expect(
      await call(
        null,
        Array.from({ length: 101 }, () => newId()),
      ),
    ).toBe("22023");
    expect(await call(null, [shop.id])).toBeUndefined();
  });
});
