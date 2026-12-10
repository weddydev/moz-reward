import { describe, expect, it } from "vitest";
import { decodeFeedCursor, decodeNearCursor, encodeFeedCursor, encodeNearCursor } from "./cursor";
import {
  MARKET_SEARCH_MAX,
  nearDistrict,
  normaliseMarketSearch,
  sellerName,
  sellerProfileName,
} from "./feed";

describe("marketplace feed rules (P4-01 step E)", () => {
  it("[P4-01] a search under 3 characters is no search; longer ones are trimmed, collapsed and capped", () => {
    expect(normaliseMarketSearch(null)).toBeNull();
    expect(normaliseMarketSearch("  ")).toBeNull();
    expect(normaliseMarketSearch("tv")).toBeNull();
    expect(normaliseMarketSearch("  road   bike ")).toBe("road bike");
    expect(normaliseMarketSearch("x".repeat(200))).toHaveLength(MARKET_SEARCH_MAX);
    // Wildcards stay text here; the service escapes them (escapeLike).
    expect(normaliseMarketSearch("50%_off")).toBe("50%_off");
  });

  it("[P4-01] a search drops control and zero-width characters before counting", () => {
    expect(normaliseMarketSearch(`a${String.fromCharCode(0x200b)}b`)).toBeNull();
    expect(normaliseMarketSearch(`so${String.fromCharCode(0x202e)}fa`)).toBe("sofa");
    expect(normaliseMarketSearch("\uFF53\uFF4F\uFF46\uFF41")).toBe("sofa");
  });

  it("[P4-01] near me reduces a district or a full postcode to its district; anything else is refused", () => {
    expect(nearDistrict("nw1")).toBe("NW1");
    expect(nearDistrict(" SW1A ")).toBe("SW1A");
    expect(nearDistrict("NW1 7AB")).toBe("NW1");
    expect(nearDistrict("nw17ab")).toBe("NW1");
    expect(nearDistrict("e14 5ab")).toBe("E14");
    expect(nearDistrict("Camden")).toBeNull();
    expect(nearDistrict("12 High St")).toBeNull();
    expect(nearDistrict("")).toBeNull();
    expect(nearDistrict("NW1 7AB extra")).toBeNull();
  });

  it("[P4-01] the seller's name: business name, else first name and initial; never the surname", () => {
    expect(
      sellerName({ firstName: "ayesha", initial: "k", sellerType: "private", businessName: null }),
    ).toBe("Ayesha K.");
    expect(
      sellerName({ firstName: "Bob", initial: null, sellerType: "private", businessName: null }),
    ).toBe("Bob");
    expect(
      sellerName({
        firstName: "Bob",
        initial: "S",
        sellerType: "business",
        businessName: "Bob's Bikes",
      }),
    ).toBe("Bob's Bikes");
    expect(
      sellerName({ firstName: null, initial: null, sellerType: "private", businessName: null }),
    ).toBe("Seller");
  });

  it("[P4-01] the profile takes the newest live listing's seller type", () => {
    const person = { firstName: "Ayesha", initial: "K" };
    expect(sellerProfileName(person, [])).toEqual({ name: "Ayesha K.", sellerType: "private" });
    expect(
      sellerProfileName(person, [
        { sellerType: "business", businessName: "AK Phones" },
        { sellerType: "private", businessName: null },
      ]),
    ).toEqual({ name: "AK Phones", sellerType: "business" });
  });
});

describe("marketplace cursors (P4-01 step E: base64url JSON, strict, size-limited)", () => {
  const id = "0193b3a2-5c1e-7000-8000-000000000001";

  it("[P4-01] a feed cursor round-trips (microseconds as text) and a near cursor carries metres and id only", () => {
    const feed = encodeFeedCursor({ at: "1796909736582123", id });
    expect(feed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFeedCursor(feed)).toEqual({ at: "1796909736582123", id });
    const near = encodeNearCursor({ m: 1234, id });
    expect(decodeNearCursor(near)).toEqual({ m: 1234, id });
    expect(JSON.parse(Buffer.from(near, "base64url").toString("utf8"))).toEqual({ m: 1234, i: id });
  });

  it("[P4-01] refuses a tampered, oversized, extra-field or wrong-kind cursor", () => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    expect(decodeFeedCursor("not base64!")).toBeNull();
    expect(decodeFeedCursor(enc({ t: "12", i: "x" }))).toBeNull();
    expect(decodeFeedCursor(enc({ t: "-1", i: id }))).toBeNull();
    expect(decodeFeedCursor(enc({ t: "12", i: id, extra: 1 }))).toBeNull();
    expect(decodeFeedCursor("A".repeat(300))).toBeNull();
    expect(decodeNearCursor(enc({ m: -1, i: id }))).toBeNull();
    expect(decodeNearCursor(enc({ m: 1.5, i: id }))).toBeNull();
    expect(decodeNearCursor(enc({ m: 60_000, i: id }))).toBeNull();
    expect(decodeNearCursor(encodeFeedCursor({ at: "12", id }))).toBeNull();
    expect(decodeFeedCursor(encodeNearCursor({ m: 1, id }))).toBeNull();
  });
});
