import { describe, expect, it } from "vitest";
import { createOfferInput, updateOfferInput } from "./input";

const SHOP = "0193a4f2-7c1e-7000-8000-000000000001";
const OFFER = "0193a4f2-7c1e-7000-8000-000000000002";

const base = {
  shopId: SHOP,
  kind: "shop",
  publish: false,
  title: "Free cookie with any coffee",
  description: "Any hot drink, any day this week.",
  terms: "",
  bannerUploadId: null,
  startsAt: "now",
  endsAt: "2027-02-12T09:00:00Z",
  audience: "all",
  audienceSegment: null,
  ageRestricted: false,
  claimsPerCustomer: 1,
  stockLimit: null,
  notify: false,
};

describe("[P3-04] offer input (zod, the first wall)", () => {
  it("[P3-04] a 60-character title passes, 61 is refused; 300/301 description and 500/501 terms likewise", () => {
    expect(createOfferInput.safeParse({ ...base, title: "W".repeat(60) }).success).toBe(true);
    expect(createOfferInput.safeParse({ ...base, title: "W".repeat(61) }).success).toBe(false);
    expect(createOfferInput.safeParse({ ...base, description: "d".repeat(300) }).success).toBe(
      true,
    );
    expect(createOfferInput.safeParse({ ...base, description: "d".repeat(301) }).success).toBe(
      false,
    );
    expect(createOfferInput.safeParse({ ...base, terms: "t".repeat(500) }).success).toBe(true);
    expect(createOfferInput.safeParse({ ...base, terms: "t".repeat(501) }).success).toBe(false);
  });

  it("[P3-04] lengths are code points: 60 emoji fit a title", () => {
    expect(createOfferInput.safeParse({ ...base, title: "🎉".repeat(60) }).success).toBe(true);
    expect(createOfferInput.safeParse({ ...base, title: "🎉".repeat(61) }).success).toBe(false);
  });

  it("[P5-14] an over-long text gets one message, however long it is (C-231)", () => {
    for (const n of [61, 130, 10_000]) {
      const r = createOfferInput.safeParse({ ...base, title: "W".repeat(n) });
      expect(r.error?.issues.map((i) => i.message)).toEqual(["Use 60 characters or fewer."]);
    }
    const terms = createOfferInput.safeParse({ ...base, terms: "t".repeat(10_000) });
    expect(terms.error?.issues.map((i) => i.message)).toEqual(["Use 500 characters or fewer."]);
    expect(createOfferInput.safeParse({ ...base, terms: "🎉".repeat(500) }).success).toBe(true);
  });

  it("[P5-14] instants: any real one passes, an endless fraction doesn't (C-231)", () => {
    const at = (endsAt: string) => createOfferInput.safeParse({ ...base, endsAt }).success;
    expect(at("2027-02-12T09:00:00.000Z")).toBe(true);
    expect(at("2027-02-12T09:00:00.123456789+05:30")).toBe(true);
    expect(at(`2027-02-12T09:00:00.${"1".repeat(5000)}Z`)).toBe(false);
  });

  it("[P3-04] empty terms become null; an empty title is refused", () => {
    const ok = createOfferInput.parse(base);
    expect(ok.terms).toBeNull();
    expect(createOfferInput.safeParse({ ...base, title: "   " }).success).toBe(false);
  });

  it("[P3-04] a segment audience accepts only P2-03 segment ids; no rating segment exists", () => {
    for (const segment of ["lapsed", "close", "top", "new"]) {
      expect(
        createOfferInput.safeParse({ ...base, audience: "segment", audienceSegment: segment })
          .success,
      ).toBe(true);
    }
    for (const segment of ["all", "five_star", "rating", "low_rating", "reviewers"]) {
      expect(
        createOfferInput.safeParse({ ...base, audience: "segment", audienceSegment: segment })
          .success,
      ).toBe(false);
    }
    expect(createOfferInput.safeParse({ ...base, audience: "segment" }).success).toBe(false);
    expect(
      createOfferInput.safeParse({ ...base, audience: "all", audienceSegment: "top" }).success,
    ).toBe(false);
  });

  it("[P3-04] an edit can't name a kind (kind never changes); limits on claims and stock", () => {
    const { kind: _k, publish: _p, ...edit } = base;
    expect(updateOfferInput.safeParse({ ...edit, offerId: OFFER }).success).toBe(true);
    expect(
      updateOfferInput.safeParse({ ...edit, offerId: OFFER, kind: "daily_drop" }).success,
    ).toBe(false);
    expect(createOfferInput.safeParse({ ...base, claimsPerCustomer: 11 }).success).toBe(false);
    expect(createOfferInput.safeParse({ ...base, claimsPerCustomer: 0 }).success).toBe(false);
    expect(createOfferInput.safeParse({ ...base, stockLimit: 10_001 }).success).toBe(false);
    expect(createOfferInput.safeParse({ ...base, stockLimit: 0 }).success).toBe(false);
  });

  it("[P3-04] a start is 'now' or an instant with a zone", () => {
    expect(createOfferInput.safeParse({ ...base, startsAt: "2027-02-11T10:00:00Z" }).success).toBe(
      true,
    );
    expect(createOfferInput.safeParse({ ...base, startsAt: "tomorrow" }).success).toBe(false);
    expect(createOfferInput.safeParse({ ...base, startsAt: "2027-02-11T10:00:00" }).success).toBe(
      false,
    );
  });
});
