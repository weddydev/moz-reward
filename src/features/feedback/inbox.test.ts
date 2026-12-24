import { describe, expect, it } from "vitest";
import { filterQuery, inboxHref, parseFilters, visitText } from "./inbox";

const NONE = { stars: "all", days: "all", replied: "all" };
const ROW = {
  id: "f",
  stars: 4,
  chips: [],
  note: null,
  createdAt: new Date(),
  customerName: "Aisha",
  customerLeft: false,
  receipt: null,
  lastVisitAt: null,
  reply: null,
};

describe("[P3-03] feedback inbox filters", () => {
  it("[P3-03] only offered values count", () => {
    expect(parseFilters({ stars: "1", days: "30", replied: "no" })).toEqual({
      stars: "1",
      days: "30",
      replied: "no",
    });
    expect(parseFilters({ stars: "6", days: "8", replied: ["yes", "no"] })).toEqual(NONE);
    expect(parseFilters({ stars: "1 OR 1=1", days: "-7", replied: "__proto__" })).toEqual(NONE);
    expect(parseFilters({})).toEqual(NONE);
  });

  it("[P3-03] the link keeps the filters and the page", () => {
    expect(inboxHref(NONE)).toBe("/dashboard/feedback");
    expect(inboxHref({ ...NONE, stars: "2", replied: "no" }, "abc")).toBe(
      "/dashboard/feedback?stars=2&replied=no&before=abc",
    );
  });

  it("[P3-03] days are UK days counting today, across both clock changes", () => {
    expect(filterQuery(NONE, new Date())).toEqual({});
    const since = (now: string) => filterQuery({ ...NONE, days: "7" }, new Date(now)).since;
    expect(since("2026-10-25T23:59:59Z")).toEqual(new Date("2026-10-18T23:00:00Z"));
    expect(since("2026-10-26T00:00:00Z")).toEqual(new Date("2026-10-19T23:00:00Z"));
    expect(since("2026-03-29T22:59:59Z")).toEqual(new Date("2026-03-23T00:00:00Z"));
    expect(since("2026-03-29T23:00:00Z")).toEqual(new Date("2026-03-24T00:00:00Z"));
  });

  it("[P3-03] stars and replied reach the query", () => {
    expect(filterQuery({ ...NONE, stars: "2", replied: "no" }, new Date())).toEqual({
      stars: 2,
      replied: false,
    });
  });

  it("[P3-03] the visit is the receipt, else the last visit", () => {
    const at = new Date("2026-12-03T10:00:00Z");
    expect(visitText({ ...ROW, receipt: { number: 1204, at }, lastVisitAt: at })).toBe(
      "Receipt 1,204, 3 Dec 2026",
    );
    expect(visitText({ ...ROW, lastVisitAt: at })).toBe("Last visit 3 Dec 2026");
    expect(visitText(ROW)).toBe("No visits yet");
  });
});

describe("[P5-14] a visit is dated on the shop's clock", () => {
  it("[P5-14] late evening in London is the next day in Riyadh; the UK as before", () => {
    const at = new Date("2026-12-03T22:00:00Z");
    const receipt = { ...ROW, receipt: { number: 7, at } };
    expect(visitText(receipt, "SA")).toBe("Receipt 7, 4 Dec 2026");
    expect(visitText({ ...ROW, lastVisitAt: at }, "PK")).toBe("Last visit 4 Dec 2026");
    expect(visitText(receipt, "GB")).toBe("Receipt 7, 3 Dec 2026");
  });
});
