import { describe, expect, it } from "vitest";
import { AREA_MAX, AREA_MESSAGES, areaMessages, parseArea } from "./area";

describe("listing area (P4-01: town or postcode district, never a full address)", () => {
  it("[P4-01] accepts a postcode district in any case and spacing, normalised to upper case", () => {
    expect(parseArea("NW1")).toEqual({ ok: true, label: "NW1", district: "NW1" });
    expect(parseArea(" nw1 ")).toEqual({ ok: true, label: "NW1", district: "NW1" });
    expect(parseArea("e14")).toEqual({ ok: true, label: "E14", district: "E14" });
    expect(parseArea("SW1A")).toEqual({ ok: true, label: "SW1A", district: "SW1A" });
    expect(parseArea("M1")).toEqual({ ok: true, label: "M1", district: "M1" });
    expect(parseArea("EC1V")).toEqual({ ok: true, label: "EC1V", district: "EC1V" });
  });

  it("[P4-01] accepts a town name, collapsing spaces, with no district", () => {
    expect(parseArea("Camden")).toEqual({ ok: true, label: "Camden", district: null });
    expect(parseArea("  Stoke-on-Trent ")).toEqual({
      ok: true,
      label: "Stoke-on-Trent",
      district: null,
    });
    expect(parseArea("King's   Lynn")).toEqual({ ok: true, label: "King's Lynn", district: null });
    expect(parseArea("Ynys Môn")).toEqual({ ok: true, label: "Ynys Môn", district: null });
  });

  it("[P4-01] accepts 'Town, DISTRICT' and keeps the district for distance", () => {
    expect(parseArea("Camden, nw1")).toEqual({ ok: true, label: "Camden, NW1", district: "NW1" });
  });

  it("[P4-01] refuses a full postcode, with or without its space", () => {
    for (const v of ["NW1 7AB", "nw17ab", "Camden, NW1 7AB", "SW1A 1AA"]) {
      expect(parseArea(v), v).toMatchObject({ ok: false, reason: "full_postcode" });
    }
  });

  it("[P4-01] refuses a house number or any other digits outside a district", () => {
    for (const v of ["12 High Street", "Flat 3", "Camden 2", "10 Downing St"]) {
      expect(parseArea(v), v).toMatchObject({ ok: false, reason: "address" });
    }
  });

  it("[P4-01] refuses empty, too long, markup and stray symbols", () => {
    expect(parseArea("")).toMatchObject({ ok: false, reason: "empty" });
    expect(parseArea("   ")).toMatchObject({ ok: false, reason: "empty" });
    expect(parseArea("a")).toMatchObject({ ok: false, reason: "invalid" });
    // P4-A close QA Q5: too long has its own words (not "use a town"), and exactly AREA_MAX is kept.
    expect(parseArea("x".repeat(AREA_MAX + 1))).toMatchObject({ ok: false, reason: "too_long" });
    expect(AREA_MESSAGES.too_long).toContain(String(AREA_MAX));
    expect(parseArea(`Saint ${"a".repeat(AREA_MAX - 6)}`)).toMatchObject({ ok: true });
    expect(parseArea("<script>")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseArea("Camden; DROP")).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("[P4-01] towns are Latin letters after NFKC (no look-alike scripts or zero-width tricks)", () => {
    expect(parseArea("Сamden")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseArea("Cam\u200bden")).toMatchObject({ ok: false, reason: "invalid" });
    expect(parseArea("Ｃａｍｄｅｎ")).toEqual({ ok: true, label: "Camden", district: null });
  });
});

describe("[P5-14] area messages for a listing not priced in pounds", () => {
  it("[P5-14] an area written like a UK district stays a plain label there (Islamabad's G10 isn't Glasgow's)", () => {
    for (const currency of ["SAR", "INR", "PKR"] as const) {
      expect(parseArea("g10", currency)).toEqual({ ok: true, label: "G10", district: null });
      expect(parseArea("Islamabad, g10", currency)).toEqual({
        ok: true,
        label: "Islamabad, G10",
        district: null,
      });
      expect(parseArea("12 High Street", currency)).toMatchObject({ reason: "address" });
      expect(parseArea("NW1 7AB", currency)).toMatchObject({ reason: "full_postcode" });
    }
    expect(parseArea("g10", "GBP")).toEqual({ ok: true, label: "G10", district: "G10" });
  });

  it("[P5-14] name no postcode district or UK place; pounds keep their words", () => {
    expect(areaMessages("GBP")).toBe(AREA_MESSAGES);
    for (const currency of ["SAR", "INR", "PKR"] as const) {
      const messages = areaMessages(currency);
      expect(Object.keys(messages).sort()).toEqual(Object.keys(AREA_MESSAGES).sort());
      for (const text of Object.values(messages)) {
        expect(text).not.toMatch(/postcode|NW1|Camden|\bUK\b/i);
        expect(text).toMatch(/district/);
      }
      expect(messages.too_long).toContain(String(AREA_MAX));
    }
  });
});
