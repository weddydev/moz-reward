import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import type { CustomerCursor, CustomerSegment, CustomerSort } from "@/lib/customers";
import { newId } from "@/lib/id";
import { londonMonthStart } from "@/lib/time";
import {
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
  type Scope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  customerExports,
  customerProfiles,
  ledgerEntries,
  memberNotes,
  phoneReveals,
  pointRequests,
  receipts,
  shopStaff,
} from "@/server/db/schema";
import { transaction, withScope } from "@/server/repos/_base";
import {
  type CustomerRow,
  readCustomer,
  readCustomerDirectory,
  readMemberNote,
  readPurchaseHistory,
  readSegmentCounts,
  revealPhoneSealed,
  writeMemberNote,
} from "@/server/repos/customers";
import { refreshShopTopSpenders } from "@/server/repos/top-spenders";
import { phoneBlindIndex } from "@/server/security/field-keys";
import { parseCustomerSearch } from "@/server/services/customer-search";
import { runTopSpendersRefresh } from "@/server/services/top-spenders-job";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/** Demo mode off: UK mobiles only. */
const UK_ONLY = { defaultCountry: "GB", allowed: ["GB"] } as const;

/**
 * P2-03 Customers page (migration 0040; security design check 29 Nov, in the P2-03 brief): the directory, its
 * segments and their boundaries, search (escaped name, exact member ID, phone only through the blind index), the
 * logged phone reveal, notes, the exports table's walls, and the definer owners' grants (pinned).
 */
const DAY = 86_400_000;
const JOB_SCOPE = systemScope("P2-03 tests: the nightly top-spenders job");

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

type Shop = Awaited<ReturnType<typeof makeShop>>;

async function teamMember(shopId: string, role: "owner" | "staff", over = {}) {
  const u = await makeUser();
  await makeStaff(shopId, u.id, role, over);
  return mintShopScope({ userId: u.id, shopId, role });
}

async function member(
  shopId: string,
  name = "Aisha Khan",
  over: Parameters<typeof makeMembership>[2] = {},
  profile: Parameters<typeof makeCustomerProfile>[1] = {},
) {
  const user = await makeUser();
  const p = await makeCustomerProfile(user.id, { fullName: name, ...profile });
  const m = await makeMembership(user.id, shopId, over);
  return { userId: user.id, memberId: p.memberId, membershipId: m.id, shopId };
}

let receiptNo = 0;
/** An approved request decided at `at` for `pence`, with its receipt; `reversed` adds the receipt's reversal. */
async function spend(
  m: { userId: string; membershipId: string; shopId: string },
  pence: number,
  at: Date,
  reversed = false,
) {
  const [r] = await db()
    .insert(pointRequests)
    .values({
      membershipId: m.membershipId,
      userId: m.userId,
      shopId: m.shopId,
      idempotencyKey: newId(),
      requestedAt: new Date(at.getTime() - 60_000),
      status: "approved",
      decidedAt: at,
      decidedBy: newId(),
      amountPence: pence,
      awardGold: Math.max(1, Math.round(pence / 100)),
    })
    .returning({ id: pointRequests.id });
  if (!r) throw new Error("no request");
  receiptNo += 1;
  const [rc] = await db()
    .insert(receipts)
    .values({
      shopId: m.shopId,
      membershipId: m.membershipId,
      requestId: r.id,
      number: receiptNo,
      data: {} as never,
      createdBy: newId(),
    })
    .returning({ id: receipts.id });
  if (!rc) throw new Error("no receipt");
  if (reversed) {
    await db()
      .insert(ledgerEntries)
      .values({
        membershipId: m.membershipId,
        shopId: m.shopId,
        type: "reversal",
        points: -1,
        receiptId: rc.id,
        idempotencyKey: `${rc.id}:reversal`,
      });
  }
  return r.id;
}

async function all(
  scope: ReturnType<typeof mintShopScope>,
  now: Date,
  segment: CustomerSegment,
  sort: CustomerSort = "recent",
  q = "",
): Promise<CustomerRow[]> {
  const out: CustomerRow[] = [];
  let after: CustomerCursor | null = null;
  for (let i = 0; i < 100; i += 1) {
    const page = await readCustomerDirectory(scope, {
      now,
      segment,
      sort,
      search: parseCustomerSearch(q, phoneBlindIndex, UK_ONLY),
      after,
      limit: 2,
    });
    out.push(...page.rows);
    if (!page.next) return out;
    after = page.next;
  }
  throw new Error("paging did not end");
}

const names = (rows: CustomerRow[]) => rows.map((r) => r.name).sort();

const directory = (scope: Scope, args: Record<string, unknown> = {}) => {
  const a = {
    now: new Date().toISOString(),
    month: londonMonthStart(new Date()).toISOString(),
    segment: "all",
    sort: "recent",
    pattern: null,
    memberId: null,
    limit: 10,
    ...args,
  };
  return withScope(scope, (q) =>
    q.execute(sql`SELECT * FROM public.shop_customer_directory(${a.now}::timestamptz,
      ${a.month}::timestamptz, ${a.segment}, ${a.sort}, ${a.pattern}, ${a.memberId}, NULL, NULL, NULL,
      ${a.limit})`),
  );
};

describe("[P2-03] customer directory: scoping", () => {
  let shopA: Shop;
  let ownerA: ReturnType<typeof mintShopScope>;
  let staffA: ReturnType<typeof mintShopScope>;
  beforeAll(async () => {
    shopA = await makeShop({ status: "active" });
    const shopB = await makeShop({ status: "active" });
    ownerA = await teamMember(shopA.id, "owner");
    staffA = await teamMember(shopA.id, "staff");
    await member(shopA.id, "Alpha Member");
    await member(shopA.id, "Beta Member");
    await member(shopB.id, "Other Shop Member");
  });

  it("lists only the scoped shop's members, for owner and staff alike", async () => {
    const now = new Date();
    expect(names(await all(ownerA, now, "all"))).toEqual(["Alpha Member", "Beta Member"]);
    expect(names(await all(staffA, now, "all"))).toEqual(["Alpha Member", "Beta Member"]);
    const counts = await readSegmentCounts(staffA, now);
    expect(counts.all).toBe(2);
  });

  it("a deactivated team member, another shop's team, a customer or an admin scope gets 42501", async () => {
    const gone = await teamMember(shopA.id, "staff", { active: false });
    expect(await pgCode(() => directory(gone))).toBe("42501");
    expect(await pgCode(() => readSegmentCounts(gone, new Date()))).toBe("42501");
    const outsider = await makeUser();
    const fake = mintShopScope({ userId: outsider.id, shopId: shopA.id, role: "owner" });
    expect(await pgCode(() => directory(fake))).toBe("42501");
    const cust = await makeUser();
    expect(await pgCode(() => directory(mintCustomerScope({ userId: cust.id })))).toBe("42501");
    const admin = await makeUser();
    await makeAdmin(admin.id, "owner");
    expect(await pgCode(() => directory(mintAdminScope({ userId: admin.id, role: "owner" })))).toBe(
      "42501",
    );
  });

  it("refuses bad sizes and names: limit > 50, a long pattern, unknown segment or sort, half a cursor", async () => {
    expect(await pgCode(() => directory(ownerA, { limit: 51 }))).toBe("22023");
    expect(await pgCode(() => directory(ownerA, { limit: 0 }))).toBe("22023");
    // A raw term since 0138 (P4-10): at most 80 characters.
    expect(await pgCode(() => directory(ownerA, { pattern: "x".repeat(81) }))).toBe("22023");
    expect(await pgCode(() => directory(ownerA, { segment: "stars" }))).toBe("22023");
    expect(await pgCode(() => directory(ownerA, { sort: "rating" }))).toBe("22023");
    expect(await pgCode(() => directory(ownerA, { sort: "name" }))).toBe("22023");
    expect(await pgCode(() => directory(ownerA, { memberId: "ABC", pattern: "%a%" }))).toBe(
      "22023",
    );
    const half = withScope(ownerA, (q) =>
      q.execute(sql`SELECT * FROM public.shop_customer_directory(now(), now() - interval '1 day', 'all',
        'recent', NULL, NULL, NULL, 5::bigint, NULL, 10)`),
    );
    expect(await pgCode(() => half)).toBe("22023");
  });

  it("moz_app may not run the internal helpers (the shop is their parameter) or touch the top-spender snapshots", async () => {
    const internal = [
      sql`SELECT * FROM public.shop_top_spenders(${shopA.id}::uuid, now())`,
      sql`SELECT * FROM public.shop_top_spenders_live(${shopA.id}::uuid, now())`,
      sql`SELECT * FROM public.shop_top_set(${shopA.id}::uuid, now())`,
      sql`SELECT public.shop_search_hits(${shopA.id}::uuid, '%Khan%', NULL, 10)`,
      sql`SELECT public.shop_search_hits_short(${shopA.id}::uuid, '%王小%', NULL, 10)`,
      sql`SELECT * FROM top_spender_snapshots`,
      sql`INSERT INTO top_spender_snapshots (shop_id, as_of, membership_ids) VALUES (${shopA.id}::uuid, now(), '{}')`,
      sql`SELECT * FROM public.shop_ingot_steps(${shopA.id}::uuid)`,
      sql`SELECT * FROM public.shop_customer_rows(${shopA.id}::uuid, now(), now(), 'all', NULL, NULL, NULL, NULL,
        NULL, NULL)`,
    ];
    for (const q of internal)
      expect(await pgCode(() => withScope(ownerA, (x) => x.execute(q)))).toBe("42501");
  });
});

describe("[P2-03] segments, with their boundaries (hand-computed counts)", () => {
  it("Lapsed 30 days: exactly 30 days is lapsed, 1 ms less is not; never visited counts from joining", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const now = new Date(Date.now() - 1000);
    const at = (ms: number) => new Date(now.getTime() - ms);
    await member(shop.id, "Exactly 30", { joinedAt: at(90 * DAY), lastVisitAt: at(30 * DAY) });
    await member(shop.id, "Almost 30", { joinedAt: at(90 * DAY), lastVisitAt: at(30 * DAY - 1) });
    await member(shop.id, "Never Visited", { joinedAt: at(31 * DAY) });
    await member(shop.id, "Joined Recently", { joinedAt: at(29 * DAY) });
    await member(shop.id, "Left Long Ago", {
      joinedAt: at(90 * DAY),
      lastVisitAt: at(60 * DAY),
      leftAt: at(40 * DAY),
    });
    await member(
      shop.id,
      "Erased Lapsed",
      { joinedAt: at(90 * DAY), lastVisitAt: at(60 * DAY) },
      { erasedAt: at(DAY) },
    );
    expect(names(await all(owner, now, "lapsed"))).toEqual(["Exactly 30", "Never Visited"]);
    expect((await readSegmentCounts(owner, now)).lapsed).toBe(2);
  });

  it("Close to reward: ≥ 75% of the ingot that is being filled (its programme version's size)", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    await makeProgramme(shop.id, 1_000);
    // Version 2 (ingot 400) from 1 Jun 2026: ingots started after it use 400, earlier ones keep 1,000.
    await db()
      .execute(sql`INSERT INTO loyalty_programs (id, shop_id, version, earn_mode, earn_rate, ingot_size,
      main_reward, milestones, tiers, active_from, rewards_from, created_by)
      SELECT ${newId()}, shop_id, 2, earn_mode, earn_rate, 400, main_reward, milestones, tiers,
             '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z', created_by
      FROM loyalty_programs WHERE shop_id = ${shop.id} AND version = 1`);
    const old = new Date("2026-03-01T00:00:00Z");
    const newer = new Date("2026-07-01T00:00:00Z");
    await member(shop.id, "Exactly 75", { joinedAt: old, progressGold: 750 });
    await member(shop.id, "Just Under", { joinedAt: old, progressGold: 749 });
    await member(shop.id, "New Size", { joinedAt: old, ingotStartedAt: newer, progressGold: 300 });
    await member(shop.id, "New Size Under", {
      joinedAt: old,
      ingotStartedAt: newer,
      progressGold: 299,
    });
    await member(shop.id, "Before Any Version", {
      joinedAt: new Date("2025-06-01T00:00:00Z"),
      progressGold: 750,
    });
    await member(shop.id, "Left Close", { joinedAt: old, progressGold: 900, leftAt: newer });
    const now = new Date();
    expect(names(await all(owner, now, "close"))).toEqual([
      "Before Any Version",
      "Exactly 75",
      "New Size",
    ]);
    expect((await readSegmentCounts(owner, now)).close).toBe(3);
    const rows = await all(owner, now, "all");
    expect(rows.find((r) => r.name === "New Size")?.ingotSize).toBe(400);
    expect(rows.find((r) => r.name === "Exactly 75")?.ingotSize).toBe(1_000);
  });

  it("a shop without a programme has nobody close to reward", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    await member(shop.id, "No Programme", { progressGold: 5_000 });
    expect(await all(owner, new Date(), "close")).toEqual([]);
    expect((await readSegmentCounts(owner, new Date())).close).toBe(0);
  });

  it("Top 10% by spend (90 days): ceil(10%) of spenders, reversals and older spend left out, ties by id", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const now = new Date(Date.now() - 1000);
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const ms: Awaited<ReturnType<typeof member>>[] = [];
    for (let i = 0; i < 21; i += 1)
      ms.push(await member(shop.id, `Spender ${String(i).padStart(2, "0")}`));
    // Every spender buys something yesterday (100 + i pence). On top: 00 spends most; 01 and 02 tie on 5,102 (the
    // lower membership id wins); 03 a lot, but reversed; 04 a lot, exactly 90 days ago (outside); 05 a lot, but left.
    for (const [i, m] of ms.entries()) await spend(m, 100 + i, ago(DAY));
    await spend(ms[0]!, 10_000, ago(DAY));
    await spend(ms[1]!, 5_001, ago(2 * DAY));
    await spend(ms[2]!, 5_000, ago(3 * DAY));
    await spend(ms[3]!, 50_000, ago(DAY), true);
    await spend(ms[4]!, 50_000, ago(90 * DAY));
    await spend(ms[5]!, 90_000, ago(DAY));
    await db().execute(
      sql`UPDATE memberships SET left_at = now() WHERE id = ${ms[5]!.membershipId}`,
    );
    await member(shop.id, "Never Spent");
    const tie = [ms[1]!, ms[2]!].sort((a, b) => (a.membershipId < b.membershipId ? -1 : 1));
    // 20 active spenders in the window (05 left) → ceil(2.0) = 2: Spender 00 and the lower id of the tie.
    const top = await all(owner, now, "top");
    expect(top.map((r) => r.membershipId).sort()).toEqual(
      [ms[0]!.membershipId, tie[0]!.membershipId].sort(),
    );
    expect((await readSegmentCounts(owner, now)).top).toBe(2);
    // Spend per row: all time, reversed receipts left out.
    const rows = await all(owner, now, "all");
    expect(rows.find((r) => r.membershipId === ms[3]!.membershipId)?.totalSpendPence).toBe(103);
    expect(rows.find((r) => r.membershipId === ms[4]!.membershipId)?.totalSpendPence).toBe(50_104);
  });

  it("Top 10% reads the nightly snapshot while it is under 26 h old, then ranks live (0041)", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const night = new Date(Date.now() - 6 * 3_600_000);
    const ms: Awaited<ReturnType<typeof member>>[] = [];
    for (let i = 0; i < 10; i += 1) ms.push(await member(shop.id, `Night ${String(i)}`));
    for (const [i, m] of ms.entries()) await spend(m, 100 + i, new Date(night.getTime() - DAY));
    // 10 spenders → ceil(1.0) = 1: Night 9 at the snapshot.
    expect(await refreshShopTopSpenders(JOB_SCOPE, shop.id, night)).toBe(1);
    // After the snapshot Night 0 outspends everyone: the snapshot still says Night 9 ("as of last night").
    await spend(ms[0]!, 90_000, new Date(night.getTime() + 3_600_000));
    const now = new Date();
    expect((await all(owner, now, "top")).map((r) => r.membershipId)).toEqual([
      ms[9]!.membershipId,
    ]);
    const counts = await readSegmentCounts(owner, now);
    expect(counts.top).toBe(1);
    expect(counts.topAsOf.getTime()).toBe(night.getTime());
    // 26 h after the snapshot it is stale: the live ranking (as of now) has Night 0 on top.
    const later = new Date(night.getTime() + 26 * 3_600_000);
    expect((await all(owner, later, "top")).map((r) => r.membershipId)).toEqual([
      ms[0]!.membershipId,
    ]);
    expect((await readSegmentCounts(owner, later)).topAsOf.getTime()).toBe(later.getTime());
    // Just under 26 h it is still the snapshot.
    const almost = new Date(night.getTime() + 26 * 3_600_000 - 1_000);
    expect((await all(owner, almost, "top")).map((r) => r.membershipId)).toEqual([
      ms[9]!.membershipId,
    ]);
    // A `now` before the snapshot never reads it (a snapshot is never from the future).
    const before = new Date(night.getTime() - 1_000);
    expect((await readSegmentCounts(owner, before)).topAsOf.getTime()).toBe(before.getTime());
  });

  it("Top 10% snapshot: a member who left or was erased since drops out of the segment and its count", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const night = new Date(Date.now() - 3_600_000);
    const ms: Awaited<ReturnType<typeof member>>[] = [];
    for (let i = 0; i < 20; i += 1) ms.push(await member(shop.id, `Gone ${String(i)}`));
    for (const [i, m] of ms.entries()) await spend(m, 100 + i, new Date(night.getTime() - DAY));
    // 20 spenders → 2 in the set: Gone 19 and Gone 18.
    expect(await refreshShopTopSpenders(JOB_SCOPE, shop.id, night)).toBe(2);
    await db().execute(
      sql`UPDATE memberships SET left_at = now() WHERE id = ${ms[19]!.membershipId}`,
    );
    await db()
      .update(customerProfiles)
      .set({ erasedAt: new Date() })
      .where(eq(customerProfiles.userId, ms[18]!.userId));
    const now = new Date();
    expect(await all(owner, now, "top")).toEqual([]);
    expect((await readSegmentCounts(owner, now)).top).toBe(0);
  });

  it("the refresh ranks each shop on its own data, and an older run never replaces a newer snapshot", async () => {
    const [a, b] = [await makeShop({ status: "active" }), await makeShop({ status: "active" })];
    const ownerA = await teamMember(a.id, "owner");
    const ownerB = await teamMember(b.id, "owner");
    const now = new Date(Date.now() - 60_000);
    const inA = await member(a.id, "Shop A Spender");
    const inB = await member(b.id, "Shop B Spender");
    await spend(inA, 500, new Date(now.getTime() - DAY));
    await spend(inB, 900_000, new Date(now.getTime() - DAY));
    // Pages of one shop: the keyset walk over shops goes past its first page and still ranks every shop.
    const run = await runTopSpendersRefresh(JOB_SCOPE, now, { pageSize: 1 });
    expect(run.shops).toBeGreaterThanOrEqual(2);
    const ids = async (shopId: string) => {
      const [row] = await db().execute<{ ids: string[]; as_of: Date | string }>(
        sql`SELECT membership_ids AS ids, as_of FROM top_spender_snapshots WHERE shop_id = ${shopId}::uuid`,
      );
      return row;
    };
    expect((await ids(a.id))?.ids).toEqual([inA.membershipId]);
    expect((await ids(b.id))?.ids).toEqual([inB.membershipId]);
    expect((await all(ownerA, new Date(), "top")).map((r) => r.membershipId)).toEqual([
      inA.membershipId,
    ]);
    expect((await all(ownerB, new Date(), "top")).map((r) => r.membershipId)).toEqual([
      inB.membershipId,
    ]);
    // A late run with an older `now` keeps the newer snapshot; a repeat of the same run writes the same set.
    expect(await refreshShopTopSpenders(JOB_SCOPE, a.id, new Date(now.getTime() - DAY))).toBeNull();
    expect(new Date((await ids(a.id))!.as_of).getTime()).toBe(now.getTime());
    expect(await refreshShopTopSpenders(JOB_SCOPE, a.id, now)).toBe(1);
    // A shop with no spend gets an empty set (read as the snapshot, not ranked live every time).
    const empty = await makeShop({ status: "active" });
    expect(await refreshShopTopSpenders(JOB_SCOPE, empty.id, now)).toBe(0);
    expect((await ids(empty.id))?.ids).toEqual([]);
  });

  it("the nightly job is a timed sweep with a system.sweep audit row when it wrote snapshots", async () => {
    const { HANDLERS } = await import("@/server/jobs/handlers");
    const sweeps = async () =>
      (await db().select().from(auditLogs).where(eq(auditLogs.action, "system.sweep"))).filter(
        (a) => (a.meta as { job?: string } | null)?.job === "top-spenders",
      ).length;
    const before = await sweeps();
    await makeShop({ status: "active" });
    await HANDLERS.scheduled["top-spenders"]({}, {} as never, { scope: null });
    expect(await sweeps()).toBe(before + 1);
  });

  it("New this month: from the London month start (BST), boundary included, left members not counted", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const now = new Date("2026-04-15T12:00:00Z");
    const start = londonMonthStart(now);
    expect(start.toISOString()).toBe("2026-03-31T23:00:00.000Z");
    await member(shop.id, "At Month Start", { joinedAt: start });
    await member(shop.id, "Just Before", { joinedAt: new Date(start.getTime() - 1) });
    await member(shop.id, "Mid Month", { joinedAt: new Date("2026-04-10T09:00:00Z") });
    await member(shop.id, "Joined And Left", {
      joinedAt: new Date("2026-04-02T09:00:00Z"),
      leftAt: new Date("2026-04-03T09:00:00Z"),
    });
    expect(names(await all(owner, now, "new"))).toEqual(["At Month Start", "Mid Month"]);
    expect((await readSegmentCounts(owner, now)).new).toBe(2);
    // In winter (GMT) the month starts at midnight UTC.
    expect(londonMonthStart(new Date("2026-12-05T10:00:00Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
});

describe("[P2-03] directory rows, paging, search", () => {
  let owner: ReturnType<typeof mintShopScope>;
  let shop: Shop;
  let other: Shop;
  const phone = "+447400123456";
  beforeAll(async () => {
    shop = await makeShop({ status: "active" });
    other = await makeShop({ status: "active" });
    owner = await teamMember(shop.id, "owner");
    const t0 = Date.now() - 50 * DAY;
    await member(shop.id, "Zara Ahmed", {
      joinedAt: new Date(t0),
      purchaseCount: 3,
      lastVisitAt: new Date(t0 + 5 * DAY),
    });
    await member(shop.id, "50% off_deal", { joinedAt: new Date(t0 + DAY), purchaseCount: 1 });
    await member(shop.id, "=HYPERLINK(evil)", {
      joinedAt: new Date(t0 + 2 * DAY),
      purchaseCount: 7,
    });
    await member(shop.id, "مريم Ali", { joinedAt: new Date(t0 + 3 * DAY), purchaseCount: 2 });
    await member(
      shop.id,
      "Phone Holder",
      { joinedAt: new Date(t0 + 4 * DAY) },
      {
        phoneEnc: "sealed-1",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex(phone),
      },
    );
    await member(
      shop.id,
      "Gone Away",
      { joinedAt: new Date(t0 + 6 * DAY), leftAt: new Date(t0 + 7 * DAY) },
      {
        phoneEnc: "sealed-2",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex(phone),
      },
    );
    await member(
      shop.id,
      "Erased Person",
      { joinedAt: new Date(t0 + 8 * DAY) },
      {
        erasedAt: new Date(),
        phoneEnc: "sealed-3",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex(phone),
      },
    );
    await member(
      other.id,
      "Phone Holder Elsewhere",
      {},
      {
        phoneEnc: "sealed-4",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex(phone),
      },
    );
  });

  it("every sort pages through all rows exactly once, in order (keyset, 2 per page)", async () => {
    const now = new Date();
    const recent = await all(owner, now, "all", "recent");
    expect(recent).toHaveLength(7);
    expect(new Set(recent.map((r) => r.membershipId)).size).toBe(7);
    const key = (r: CustomerRow) => (r.lastVisitAt ?? r.joinedAt).getTime();
    for (let i = 1; i < recent.length; i += 1)
      expect(key(recent[i - 1]!)).toBeGreaterThanOrEqual(key(recent[i]!));
    const joined = await all(owner, now, "all", "joined");
    expect(joined.map((r) => r.joinedAt.getTime())).toEqual(
      [...joined].map((r) => r.joinedAt.getTime()).sort((a, b) => b - a),
    );
    const visits = await all(owner, now, "all", "visits");
    expect(visits.map((r) => r.visits)).toEqual([7, 3, 2, 1, 0, 0, 0]);
    // Ties (three members with 0 visits) are ordered by membership id, newest id first, and still page once each.
    const zero = visits.filter((r) => r.visits === 0).map((r) => r.membershipId);
    expect(zero).toEqual([...zero].sort().reverse());
  });

  it("an erased member is a Former member: no name, no member ID, never found by a search", async () => {
    const rows = await all(owner, new Date(), "all");
    const erased = rows.filter((r) => r.erased);
    expect(erased).toHaveLength(1);
    expect(erased[0]?.name).toBeNull();
    expect(erased[0]?.memberId).toBeNull();
    expect(await all(owner, new Date(), "all", "recent", "Erased")).toEqual([]);
  });

  it("a member who left shows in All with leftAt set", async () => {
    const rows = await all(owner, new Date(), "all");
    expect(rows.find((r) => r.name === "Gone Away")?.leftAt).toBeInstanceOf(Date);
  });

  it("name search escapes % and _ (they match themselves), finds Unicode/RTL and a leading =", async () => {
    const now = new Date();
    expect(names(await all(owner, now, "all", "recent", "0% o"))).toEqual(["50% off_deal"]);
    expect(names(await all(owner, now, "all", "recent", "f_d"))).toEqual(["50% off_deal"]);
    // As wildcards, "a%a" and "a_a" would match "Zara Ahmed"; escaped, they match nothing.
    expect(names(await all(owner, now, "all", "recent", "a%a"))).toEqual([]);
    expect(names(await all(owner, now, "all", "recent", "a_a"))).toEqual([]);
    // Under 3 characters nothing is searched (DECISIONS 29 Nov), and the definer refuses such a pattern itself.
    expect(await all(owner, now, "all", "recent", "%")).toEqual([]);
    expect(await all(owner, now, "all", "recent", "za")).toEqual([]);
    const short = withScope(owner, (q) =>
      q.execute(sql`SELECT * FROM public.shop_customer_directory(now(), now() - interval '1 day', 'all',
        'recent', 'za', NULL, NULL, NULL, NULL, 10)`),
    );
    expect(await pgCode(() => short)).toBe("22023");
    expect(names(await all(owner, now, "all", "recent", "مريم"))).toEqual(["مريم Ali"]);
    expect(names(await all(owner, now, "all", "recent", "=hyper"))).toEqual(["=HYPERLINK(evil)"]);
    expect(names(await all(owner, now, "all", "recent", "zara"))).toEqual(["Zara Ahmed"]);
  });

  it("member ID search is exact (case-insensitive input), a prefix finds nothing by ID", async () => {
    const now = new Date();
    const rows = await all(owner, now, "all");
    const zara = rows.find((r) => r.name === "Zara Ahmed");
    const id = zara?.memberId ?? "";
    expect(names(await all(owner, now, "all", "recent", id.toLowerCase()))).toEqual(["Zara Ahmed"]);
    expect(names(await all(owner, now, "all", "recent", id.slice(0, 5)))).toEqual([]);
  });

  it("phone search matches only the exact number through the blind index: active members of this shop", async () => {
    const now = new Date();
    expect(names(await all(owner, now, "all", "recent", "07400 123456"))).toEqual(["Phone Holder"]);
    expect(names(await all(owner, now, "all", "recent", "+44 7400 123456"))).toEqual([
      "Phone Holder",
    ]);
    expect(await all(owner, now, "all", "recent", "07400123457")).toEqual([]);
    // A plaintext prefix is not a number: it is a name search and matches nobody.
    expect(await all(owner, now, "all", "recent", "07400")).toEqual([]);
    // The function takes a 64-hex blind index only.
    expect(
      await pgCode(() =>
        withScope(owner, (q) =>
          q.execute(sql`SELECT * FROM public.shop_members_by_phone_hash('07400%')`),
        ),
      ),
    ).toBe("22023");
  });

  it("readCustomer gives one member of the scoped shop in any state, nothing for another shop's", async () => {
    const rows = await all(owner, new Date(), "all");
    const gone = rows.find((r) => r.name === "Gone Away");
    expect((await readCustomer(owner, gone!.membershipId, new Date()))?.name).toBe("Gone Away");
    const elsewhere = await member(other.id, "Not Here");
    expect(await readCustomer(owner, elsewhere.membershipId, new Date())).toBeNull();
  });

  it("[P5-14] readCustomer says whether a visit ever recorded an amount, a reversed one too", async () => {
    const shop = await makeShop({ status: "active" });
    const team = await teamMember(shop.id, "staff");
    const [none, some, reversed] = [
      await member(shop.id, "No Amounts"),
      await member(shop.id, "Some Amounts"),
      await member(shop.id, "Reversed Amounts"),
    ];
    const at = new Date(Date.now() - DAY);
    await spend(some, 500, at);
    await spend(reversed, 700, at, true);
    const read = async (m: { membershipId: string }) => {
      const row = await readCustomer(team, m.membershipId, new Date());
      return [row?.totalSpendPence, row?.hasAmounts];
    };
    expect(await read(none)).toEqual([0, false]);
    expect(await read(some)).toEqual([500, true]);
    expect(await read(reversed)).toEqual([0, true]);
  });

  it("[P5-14] the list says so too: no amount ever recorded is not £0.00 (follow-up 506b)", async () => {
    const shop = await makeShop({ status: "active" });
    const team = await teamMember(shop.id, "staff");
    const [never, blank, some, both, reversed] = [
      await member(shop.id, "No Visits"),
      await member(shop.id, "Blank Amounts"),
      await member(shop.id, "Some Amounts"),
      await member(shop.id, "One Reversed"),
      await member(shop.id, "All Reversed"),
    ];
    const at = new Date(Date.now() - DAY);
    await spend(blank, 300, at);
    await db().execute(
      sql`UPDATE point_requests SET amount_pence = NULL WHERE membership_id = ${blank.membershipId}`,
    );
    await spend(some, 500, at);
    await spend(both, 400, at);
    await spend(both, 900, at, true);
    await spend(reversed, 700, at, true);
    const rows = await all(team, new Date(), "all");
    const of = (m: { membershipId: string }) => {
      const row = rows.find((r) => r.membershipId === m.membershipId);
      return [row?.totalSpendPence, row?.hasAmounts];
    };
    expect(of(never)).toEqual([0, false]);
    expect(of(blank)).toEqual([0, false]);
    expect(of(some)).toEqual([500, true]);
    expect(of(both)).toEqual([400, true]);
    expect(of(reversed)).toEqual([0, true]);
  });

  it("star rating is never a column of the directory", async () => {
    const [row] = await directory(owner);
    expect(Object.keys(row ?? {}).some((k) => /star|rating|review/i.test(k))).toBe(false);
  });
});

describe("[P2-03] phone reveal", () => {
  let shop: Shop;
  let owner: ReturnType<typeof mintShopScope>;
  let m: Awaited<ReturnType<typeof member>>;
  beforeAll(async () => {
    shop = await makeShop({ status: "active" });
    owner = await teamMember(shop.id, "owner");
    m = await member(
      shop.id,
      "Reveal Me",
      {},
      {
        phoneEnc: "sealed-r",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex("+447400999888"),
      },
    );
  });
  const reveals = (memberUserId: string) =>
    db().select().from(phoneReveals).where(eq(phoneReveals.memberUserId, memberUserId));

  it("an owner's reveal returns the sealed number and writes one log row (who, whom, when)", async () => {
    const id = newId();
    const before = Date.now();
    const got = await transaction(owner, (tx) => revealPhoneSealed(owner, id, m.membershipId, tx));
    expect(got).toEqual({ memberUserId: m.userId, phoneEnc: "sealed-r", phoneKeyId: "k1" });
    const rows = await reveals(m.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      shopId: shop.id,
      memberUserId: m.userId,
      revealedBy: owner.userId,
    });
    expect(rows[0]!.revealedAt.getTime()).toBeGreaterThanOrEqual(before - 5_000);
  });

  it("staff without the permission get 42501 and no log row; with can_reveal_phone they may", async () => {
    const plain = await teamMember(shop.id, "staff");
    const n = (await reveals(m.userId)).length;
    expect(
      await pgCode(() =>
        transaction(plain, (tx) => revealPhoneSealed(plain, newId(), m.membershipId, tx)),
      ),
    ).toBe("42501");
    expect(await reveals(m.userId)).toHaveLength(n);
    const allowed = await teamMember(shop.id, "staff", { canRevealPhone: true });
    expect(
      (await transaction(allowed, (tx) => revealPhoneSealed(allowed, newId(), m.membershipId, tx)))
        ?.phoneEnc,
    ).toBe("sealed-r");
    expect(await reveals(m.userId)).toHaveLength(n + 1);
    // Deactivated, the permission goes with the role.
    await db().update(shopStaff).set({ active: false }).where(eq(shopStaff.userId, allowed.userId));
    expect(
      await pgCode(() =>
        transaction(allowed, (tx) => revealPhoneSealed(allowed, newId(), m.membershipId, tx)),
      ),
    ).toBe("42501");
  });

  it("a left, erased or other shop's member gives nothing and logs nothing", async () => {
    const left = await member(
      shop.id,
      "Left One",
      { leftAt: new Date() },
      {
        phoneEnc: "x",
        phoneKeyId: "k1",
        phoneHash: phoneBlindIndex("+447400111222"),
      },
    );
    const erased = await member(shop.id, "Erased One", {}, { erasedAt: new Date() });
    const otherShop = await makeShop({ status: "active" });
    const elsewhere = await member(otherShop.id, "Elsewhere");
    for (const x of [left, erased, elsewhere]) {
      expect(
        await transaction(owner, (tx) => revealPhoneSealed(owner, newId(), x.membershipId, tx)),
      ).toBeNull();
      expect(await reveals(x.userId)).toEqual([]);
    }
  });

  it("the web role can't read, write, change or remove reveal rows; nobody can change one", async () => {
    expect(await pgCode(() => withScope(owner, (q) => q.select().from(phoneReveals)))).toBe(
      "42501",
    );
    expect(
      await pgCode(() =>
        withScope(owner, (q) =>
          q
            .insert(phoneReveals)
            .values({ shopId: shop.id, memberUserId: m.userId, revealedBy: owner.userId }),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        db()
          .update(phoneReveals)
          .set({ revealedAt: new Date(0) })
          .where(eq(phoneReveals.shopId, shop.id)),
      ),
    ).toBe("42501");
  });
});

describe("[P2-03] member notes", () => {
  it("the shop's team writes one note per member; other shops, former staff and spoofed authors can't", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const staff = await teamMember(shop.id, "staff");
    const m = await member(shop.id, "Noted Member");
    await writeMemberNote(staff, m.userId, "Likes oat milk");
    expect((await readMemberNote(owner, m.userId))?.body).toBe("Likes oat milk");
    await writeMemberNote(owner, m.userId, "Oat milk, no sugar");
    expect(await readMemberNote(staff, m.userId)).toMatchObject({
      body: "Oat milk, no sugar",
      updatedBy: owner.userId,
    });
    // Another shop's team sees nothing and can't write onto this shop's member.
    const otherShop = await makeShop({ status: "active" });
    const otherOwner = await teamMember(otherShop.id, "owner");
    expect(await readMemberNote(otherOwner, m.userId)).toBeNull();
    expect(await pgCode(() => writeMemberNote(otherOwner, m.userId, "hi"))).toBe("23503");
    // A spoofed author is refused by RLS.
    expect(
      await pgCode(() =>
        withScope(staff, (q) =>
          q
            .update(memberNotes)
            .set({ body: "x", updatedBy: owner.userId })
            .where(eq(memberNotes.memberUserId, m.userId)),
        ),
      ),
    ).toBe("42501");
    // Over 300 characters is refused; an empty body removes the note.
    expect(await pgCode(() => writeMemberNote(owner, m.userId, "x".repeat(301)))).toBe("23514");
    await writeMemberNote(owner, m.userId, "");
    expect(await readMemberNote(owner, m.userId)).toBeNull();
    const gone = await teamMember(shop.id, "staff", { active: false });
    expect(await pgCode(() => writeMemberNote(gone, m.userId, "late"))).toBe("42501");
  });
});

describe("[P2-03] purchase history", () => {
  it("lists the member's approved requests in this shop, newest first, keyset pages", async () => {
    const shop = await makeShop({ status: "active" });
    const staff = await teamMember(shop.id, "staff");
    const m = await member(shop.id, "History Member");
    const t = Date.now() - 10 * DAY;
    const ids = [];
    for (let i = 0; i < 3; i += 1) ids.push(await spend(m, 500 + i, new Date(t + i * DAY)));
    const first = await readPurchaseHistory(staff, m.membershipId, null, 2);
    expect(first.map((l) => l.requestId)).toEqual([ids[2], ids[1]]);
    const last = first.at(-1)!;
    const rest = await readPurchaseHistory(
      staff,
      m.membershipId,
      { at: last.approvedAt, id: last.requestId },
      2,
    );
    expect(rest.map((l) => l.requestId)).toEqual([ids[0]]);
    const otherShop = await makeShop({ status: "active" });
    const outsider = await teamMember(otherShop.id, "owner");
    expect(await readPurchaseHistory(outsider, m.membershipId, null, 10)).toEqual([]);
  });
});

describe("[P2-03] customer_exports walls", () => {
  it("owners insert a pending export in their own name; staff can't; one open export per shop", async () => {
    const shop = await makeShop({ status: "active" });
    const owner = await teamMember(shop.id, "owner");
    const staff = await teamMember(shop.id, "staff");
    const insert = (s: ReturnType<typeof mintShopScope>, over = {}) =>
      withScope(s, (q) =>
        q
          .insert(customerExports)
          .values({ shopId: shop.id, requestedBy: s.userId, ...over })
          .returning(),
      );
    expect(await pgCode(() => insert(staff))).toBe("42501");
    expect(await pgCode(() => insert(owner, { status: "ready" }))).toBe("42501");
    expect(await pgCode(() => insert(owner, { fileKey: "exports/x.csv" }))).toBe("42501");
    const [row] = await insert(owner);
    expect(row?.status).toBe("pending");
    expect(await pgCode(() => insert(owner))).toBe("23505");
    // Staff can't see it; the owner may stamp a download only on a ready file.
    expect(await withScope(staff, (q) => q.select().from(customerExports))).toEqual([]);
    expect(
      await pgCode(() =>
        withScope(owner, (q) =>
          q
            .update(customerExports)
            .set({ downloadedAt: sql`now()` })
            .where(eq(customerExports.id, row!.id)),
        ),
      ),
    ).toBe("42501");
    await db()
      .update(customerExports)
      .set({
        status: "ready",
        finishedAt: new Date(),
        rowCount: 0,
        fileKey: `exports/${shop.id}/${row!.id}.csv`,
      })
      .where(eq(customerExports.id, row!.id));
    await withScope(owner, (q) =>
      q
        .update(customerExports)
        .set({ downloadedAt: sql`now()` })
        .where(eq(customerExports.id, row!.id)),
    );
    expect(
      await pgCode(() =>
        withScope(owner, (q) =>
          q
            .update(customerExports)
            .set({ fileKey: "exports/other.csv" })
            .where(eq(customerExports.id, row!.id)),
        ),
      ),
    ).toBe("42501");
  });
});

describe("[P2-03] definer owners' grants (pinned)", () => {
  it("moz_rls_phone reads exactly the phone columns it needs; only the migrator is in it; it can't log in", async () => {
    const cols = await db().execute<{
      table_name: string;
      column_name: string;
      privilege_type: string;
    }>(sql`
      SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
      WHERE grantee = 'moz_rls_phone' ORDER BY 1, 3, 2`);
    expect([...cols].map((c) => `${c.table_name}.${c.column_name}:${c.privilege_type}`)).toEqual([
      "customer_profiles.erased_at:SELECT",
      "customer_profiles.phone_enc:SELECT",
      "customer_profiles.phone_hash:SELECT",
      "customer_profiles.phone_key_id:SELECT",
      "customer_profiles.user_id:SELECT",
      "memberships.id:SELECT",
      "memberships.left_at:SELECT",
      "memberships.shop_id:SELECT",
      "memberships.user_id:SELECT",
      "phone_reveals.id:INSERT",
      "phone_reveals.member_user_id:INSERT",
      "phone_reveals.revealed_by:INSERT",
      "phone_reveals.shop_id:INSERT",
      "shop_staff.active:SELECT",
      "shop_staff.can_reveal_phone:SELECT",
      "shop_staff.role:SELECT",
      "shop_staff.shop_id:SELECT",
      "shop_staff.user_id:SELECT",
    ]);
    const table = await db().execute(sql`
      SELECT 1 FROM information_schema.table_privileges WHERE grantee = 'moz_rls_phone'`);
    expect([...table]).toEqual([]);
    const members = await db().execute<{ member: string }>(sql`
      SELECT m.rolname AS member FROM pg_auth_members am
      JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
      WHERE r.rolname = 'moz_rls_phone'`);
    const [me] = await db().execute<{ user: string }>(sql`SELECT current_user AS "user"`);
    expect([...members].map((m) => m.member)).toEqual([me?.user]);
    const [role] = await db().execute<{ login: boolean; bypass: boolean }>(sql`
      SELECT rolcanlogin AS login, rolbypassrls AS bypass FROM pg_roles WHERE rolname = 'moz_rls_phone'`);
    expect(role).toEqual({ login: false, bypass: false });
  });

  it("moz_rls (the directory's owner) has no phone column", async () => {
    const cols = await db().execute<{ column_name: string }>(sql`
      SELECT column_name FROM information_schema.column_privileges
      WHERE grantee = 'moz_rls' AND table_name = 'customer_profiles' ORDER BY 1`);
    expect([...cols].map((c) => c.column_name)).toEqual([
      "erased_at",
      "full_name",
      "is_adult_confirmed", // P3-06: the claim guard's 18+ check (0068)
      "member_id",
      "user_id",
    ]);
  });

  it("erased_at and can_reveal_phone start empty / off", async () => {
    const u = await makeUser();
    const p = await makeCustomerProfile(u.id);
    expect(p.erasedAt).toBeNull();
    const shop = await makeShop({ status: "active" });
    const s = await makeStaff(shop.id, u.id, "staff");
    expect(s.canRevealPhone).toBe(false);
    const [row] = await db()
      .select()
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, u.id));
    expect(row?.erasedAt).toBeNull();
  });
});
