import { describe, expect, it } from "vitest";
import {
  buildRecap,
  pickFavourite,
  rankVisitedShops,
  RECAP_RUN_HOUR,
  recapDueAt,
  recapMonthOf,
  recapRunMonth,
  recapShownMonths,
  type RecapShopRow,
} from "./recap";

const row = (over: Partial<RecapShopRow> & { shopId: string }): RecapShopRow => ({
  shopName: over.shopId.toUpperCase(),
  visits: 1,
  gold: 10,
  ingots: 0,
  ...over,
});

describe("[P3-12] monthly recap: the month window in UK time", () => {
  it("a run on 1 Dec 09:00 UK covers November: 1 Nov 00:00 GMT to 1 Dec 00:00 GMT", () => {
    const m = recapRunMonth(new Date("2026-12-01T09:00:00Z"));
    expect(m.month).toBe("2026-11");
    expect(m.from.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(m.to.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("March (spring change, 31 Mar 2026 BST) ends at 1 Apr 00:00 BST = 31 Mar 23:00 UTC", () => {
    const m = recapMonthOf("2026-03");
    expect(m.from.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(m.to.toISOString()).toBe("2026-03-31T23:00:00.000Z");
    // 31 days minus the lost hour.
    expect(m.to.getTime() - m.from.getTime()).toBe((31 * 24 - 1) * 3_600_000);
  });

  it("October (autumn change, 25 Oct 2026) starts at 1 Oct 00:00 BST and is one hour longer", () => {
    const m = recapMonthOf("2026-10");
    expect(m.from.toISOString()).toBe("2026-09-30T23:00:00.000Z");
    expect(m.to.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(m.to.getTime() - m.from.getTime()).toBe((31 * 24 + 1) * 3_600_000);
  });

  it("the month is the one before the UK date at the run: 31 Oct 23:59:59 vs 1 Nov 00:00:00 (GMT)", () => {
    // 31 Oct 2026 is GMT (after the 25 Oct change): 23:59:59 UK = 23:59:59Z.
    expect(recapRunMonth(new Date("2026-10-31T23:59:59Z")).month).toBe("2026-09");
    expect(recapRunMonth(new Date("2026-11-01T00:00:00Z")).month).toBe("2026-10");
  });

  it("a run in BST: 1 Apr 00:00:00 BST (31 Mar 23:00Z) is already April, so the month is March", () => {
    expect(recapRunMonth(new Date("2026-03-31T22:59:59Z")).month).toBe("2026-02");
    expect(recapRunMonth(new Date("2026-03-31T23:00:00Z")).month).toBe("2026-03");
  });

  it("January's run covers December of the year before", () => {
    const m = recapRunMonth(new Date("2027-01-01T09:00:00Z"));
    expect(m.month).toBe("2026-12");
    expect(m.to.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("is due on the 1st at 09:00 UK, BST or GMT", () => {
    expect(RECAP_RUN_HOUR).toBe(9);
    // April's recap (for March) runs 1 Apr 09:00 BST = 08:00Z.
    expect(recapDueAt("2026-03").toISOString()).toBe("2026-04-01T08:00:00.000Z");
    expect(recapDueAt("2026-11").toISOString()).toBe("2026-12-01T09:00:00.000Z");
  });

  it("refuses a month that is not YYYY-MM", () => {
    expect(() => recapMonthOf("2026-13")).toThrow(RangeError);
    expect(() => recapMonthOf("26-01")).toThrow(RangeError);
    expect(() => recapMonthOf("2026-1")).toThrow(RangeError);
  });
});

describe("[P3-12] monthly recap: favourite shop and totals", () => {
  it("favourite = most visits", () => {
    const fav = pickFavourite([
      row({ shopId: "a", visits: 2, gold: 900 }),
      row({ shopId: "b", visits: 3, gold: 10 }),
    ]);
    expect(fav?.shopId).toBe("b");
  });

  it("a visit tie goes to the most gold", () => {
    const fav = pickFavourite([
      row({ shopId: "a", visits: 3, gold: 40 }),
      row({ shopId: "b", visits: 3, gold: 90 }),
    ]);
    expect(fav?.shopId).toBe("b");
  });

  it("a full tie is settled by shop name, then id, whatever the input order", () => {
    const a = row({ shopId: "z1", shopName: "Alder", visits: 2, gold: 50 });
    const b = row({ shopId: "a1", shopName: "Birch", visits: 2, gold: 50 });
    expect(pickFavourite([a, b])?.shopId).toBe("z1");
    expect(pickFavourite([b, a])?.shopId).toBe("z1");
    const c = row({ shopId: "b2", shopName: "Same", visits: 1, gold: 1 });
    const d = row({ shopId: "b1", shopName: "Same", visits: 1, gold: 1 });
    expect(pickFavourite([c, d])?.shopId).toBe("b1");
  });

  it("a shop with 0 visits (gold from a referral bonus only) is never the favourite", () => {
    expect(pickFavourite([row({ shopId: "a", visits: 0, gold: 500 })])).toBeNull();
  });

  it("sums visits, gold and ingots across shops and names the favourite", () => {
    const recap = buildRecap("2026-11", [
      row({ shopId: "a", shopName: "Brew & Bloom Café", visits: 4, gold: 300, ingots: 1 }),
      row({ shopId: "b", shopName: "Corner Deli", visits: 1, gold: 25, ingots: 0 }),
    ]);
    expect(recap).toEqual({
      month: "2026-11",
      visits: 5,
      gold: 325,
      ingots: 1,
      favouriteShopId: "a",
      favouriteShopName: "Brew & Bloom Café",
    });
  });

  it("negative net gold at one shop (a reversal of an earlier month's award) counts as 0, not against others", () => {
    const recap = buildRecap("2026-11", [
      row({ shopId: "a", visits: 1, gold: -80 }),
      row({ shopId: "b", visits: 1, gold: 20 }),
    ]);
    expect(recap?.gold).toBe(20);
  });

  it("no recap for a customer with 0 visits in the month (no rows, or rows with 0 visits)", () => {
    expect(buildRecap("2026-11", [])).toBeNull();
    expect(
      buildRecap("2026-11", [row({ shopId: "a", visits: 0, gold: 100, ingots: 0 })]),
    ).toBeNull();
  });

  it("refuses counts that are not whole, non-negative numbers", () => {
    expect(() => buildRecap("2026-11", [row({ shopId: "a", visits: 1.5 })])).toThrow(RangeError);
    expect(() => buildRecap("2026-11", [row({ shopId: "a", visits: -1 })])).toThrow(RangeError);
    expect(() => buildRecap("2026-11", [row({ shopId: "a", ingots: Number.NaN })])).toThrow(
      RangeError,
    );
  });
});

describe("[P3-12] monthly recap: which shop the push comes from", () => {
  it("ranks the shops visited in the month in favourite order; shops with 0 visits are left out", () => {
    const rows = [
      row({ shopId: "c", visits: 1, gold: 5 }),
      row({ shopId: "a", visits: 3, gold: 10 }),
      row({ shopId: "z", visits: 0, gold: 50 }),
      row({ shopId: "b", visits: 1, gold: 40 }),
    ];
    expect(rankVisitedShops(rows).map((r) => r.shopId)).toEqual(["a", "b", "c"]);
    expect(rankVisitedShops(rows)[0]).toEqual(pickFavourite(rows));
  });

  it("is empty when no shop had a visit, and never reorders its input", () => {
    const rows = [row({ shopId: "b", visits: 0 }), row({ shopId: "a", visits: 0 })];
    expect(rankVisitedShops(rows)).toEqual([]);
    expect(rows.map((r) => r.shopId)).toEqual(["b", "a"]);
  });
});

describe("[P3-12] monthly recap: the months Me shows", () => {
  it.each([
    // The last instant of October in UK time (BST ends 25 Oct 2026) still shows September's and August's.
    ["2026-10-31T23:59:59Z", ["2026-09", "2026-08"]],
    // 00:00 UK on 1 Nov (GMT): November has begun, so October's recap is the newest.
    ["2026-11-01T00:00:00Z", ["2026-10", "2026-09"]],
    // 00:00 UK on 1 Apr is 23:00 UTC on 31 Mar (BST): already April in the UK.
    ["2026-03-31T22:59:59Z", ["2026-02", "2026-01"]],
    ["2026-03-31T23:00:00Z", ["2026-03", "2026-02"]],
    // Across a year end.
    ["2027-01-15T12:00:00Z", ["2026-12", "2026-11"]],
    ["2027-02-01T09:00:00Z", ["2027-01", "2026-12"]],
  ])("at %s → %j", (at, months) => {
    expect(recapShownMonths(new Date(at))).toEqual(months);
  });
});
