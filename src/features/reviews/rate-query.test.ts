import { describe, expect, it } from "vitest";
import { rateFromQuery } from "./rate-query";

const A = "0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8a9b";
const B = "0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8a9c";

describe("[P3-14] ?rate= on the shop page (P3 close review M2)", () => {
  it("[P3-14] ?rate=1 opens the sheet without a receipt", () => {
    expect(rateFromQuery("1", [A])).toEqual({ receiptId: null });
    expect(rateFromQuery("1", [])).toEqual({ receiptId: null });
  });

  it("[P3-14] ?rate=<receipt> opens that receipt's sheet only when it is one of the caller's receipts here", () => {
    expect(rateFromQuery(A, [B, A])).toEqual({ receiptId: A });
    expect(rateFromQuery(A, [B])).toBeNull();
    expect(rateFromQuery(A, [])).toBeNull();
  });

  it("[P3-14] anything else opens nothing: absent, repeated, not a uuid, other casing or padding", () => {
    expect(rateFromQuery(undefined, [A])).toBeNull();
    expect(rateFromQuery([A, A], [A])).toBeNull();
    expect(rateFromQuery(["1"], [A])).toBeNull();
    expect(rateFromQuery("", [A])).toBeNull();
    expect(rateFromQuery("0", [A])).toBeNull();
    expect(rateFromQuery("true", [A])).toBeNull();
    expect(rateFromQuery(` ${A}`, [` ${A}`])).toBeNull();
    expect(rateFromQuery("not-a-uuid", ["not-a-uuid"])).toBeNull();
    expect(rateFromQuery(A.toUpperCase(), [A])).toBeNull();
  });
});
