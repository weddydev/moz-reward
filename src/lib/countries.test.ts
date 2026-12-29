import { describe, expect, it } from "vitest";
import {
  countriesOn,
  isCountryList,
  COUNTRIES,
  COUNTRY_CODES,
  countryInText,
  countryName,
  isCountryCode,
  normalisePostalCode,
  phoneHomeOf,
  pinInCountry,
  ruleClock,
} from "./countries";

describe("[DI-01] country registry", () => {
  it("lists the four demo countries, the UK first", () => {
    expect(COUNTRY_CODES).toEqual(["GB", "SA", "IN", "PK"]);
    expect(COUNTRIES.SA).toMatchObject({
      name: "Saudi Arabia",
      timeZone: "Asia/Riyadh",
      currency: "SAR",
      dialCode: "+966",
    });
    expect(COUNTRIES.IN.timeZone).toBe("Asia/Kolkata");
    expect(COUNTRIES.PK.timeZone).toBe("Asia/Karachi");
    expect(COUNTRIES.GB.timeZone).toBe("Europe/London");
  });

  it("matches a code exactly: lower case, unknown and empty codes are refused", () => {
    for (const code of COUNTRY_CODES) expect(isCountryCode(code)).toBe(true);
    for (const bad of ["sa", "Gb", "US", "", " GB", "GBR", null, undefined, 1, {}]) {
      expect(isCountryCode(bad)).toBe(false);
    }
  });

  it("[IC-1] the countries that are on: the UK always, the listed ones in the registry's order", () => {
    expect(countriesOn(undefined)).toEqual(["GB"]);
    expect(countriesOn("")).toEqual(["GB"]);
    expect(countriesOn("PK,SA")).toEqual(["GB", "SA", "PK"]);
    expect(countriesOn("SA,IN,PK")).toEqual(["GB", "SA", "IN", "PK"]);
  });

  it("[IC-1] drops what it doesn't know at call time: the UK alone when nothing is left", () => {
    expect(countriesOn("sa,XX,SA,SA")).toEqual(["GB", "SA"]);
    expect(countriesOn("fr, IN,1")).toEqual(["GB"]);
  });

  it("[IC-1] a list for the settings: known codes, no UK, no repeat, no spaces", () => {
    for (const ok of ["SA", "SA,IN,PK", "PK,IN"]) expect(isCountryList(ok), ok).toBe(true);
    for (const bad of ["", "GB", "sa", "SA,SA", "SA, IN", "SA,", "SA;IN"])
      expect(isCountryList(bad), bad).toBe(false);
  });

  it("names a country, and an unknown code falls back to the UK", () => {
    expect(countryName("IN")).toBe("India");
    expect(countryName("XX")).toBe("United Kingdom");
  });

  it("puts each country's map centre inside its own box", () => {
    for (const code of COUNTRY_CODES) {
      expect(pinInCountry(COUNTRIES[code].centre, code)).toBe(true);
    }
  });

  it("places Riyadh, Delhi and Karachi in their countries, and London outside them", () => {
    expect(pinInCountry({ lat: 24.7136, lng: 46.6753 }, "SA")).toBe(true);
    expect(pinInCountry({ lat: 28.6139, lng: 77.209 }, "IN")).toBe(true);
    expect(pinInCountry({ lat: 24.8607, lng: 67.0011 }, "PK")).toBe(true);
    const london = { lat: 51.5074, lng: -0.1278 };
    expect(pinInCountry(london, "GB")).toBe(true);
    for (const code of ["SA", "IN", "PK"] as const) expect(pinInCountry(london, code)).toBe(false);
    expect(pinInCountry({ lat: 24.7136, lng: 46.6753 }, "GB")).toBe(false);
  });

  it("refuses a pin that isn't a finite number", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(pinInCountry({ lat: bad, lng: 46.6 }, "SA")).toBe(false);
      expect(pinInCountry({ lat: 24.7, lng: bad }, "SA")).toBe(false);
    }
  });
});

describe("[DI-01] postal codes outside the UK", () => {
  it("accepts each country's shape, spaces ignored", () => {
    expect(normalisePostalCode("12271", "SA")).toBe("12271");
    expect(normalisePostalCode(" 110 001 ", "IN")).toBe("110001");
    expect(normalisePostalCode("75500", "PK")).toBe("75500");
  });

  it("refuses the wrong length or letters", () => {
    expect(normalisePostalCode("1227", "SA")).toBeNull();
    expect(normalisePostalCode("122711", "SA")).toBeNull();
    expect(normalisePostalCode("11000", "IN")).toBeNull();
    expect(normalisePostalCode("7550A", "PK")).toBeNull();
    expect(normalisePostalCode("NW1 7JR", "SA")).toBeNull();
  });

  it("keeps the UK postcode rule for GB", () => {
    expect(normalisePostalCode("nw17jr", "GB")).toBe("NW1 7JR");
    expect(normalisePostalCode("12271", "GB")).toBeNull();
  });

  it("labels the field per country", () => {
    expect(COUNTRIES.GB.postal.label).toBe("Postcode");
    expect(COUNTRIES.GB.postal.required).toBe(true);
    expect(COUNTRIES.IN.postal.label).toBe("PIN code");
    for (const code of ["SA", "IN", "PK"] as const)
      expect(COUNTRIES[code].postal.required).toBe(false);
  });
});

describe("[DI-02] the country a shop's phone numbers are read as", () => {
  it("is the shop's own while it's allowed, else the UK (switch off, unknown or missing country)", () => {
    expect(phoneHomeOf("SA", COUNTRY_CODES)).toBe("SA");
    expect(phoneHomeOf("SA", ["GB"])).toBe("GB");
    expect(phoneHomeOf("sa", COUNTRY_CODES)).toBe("GB");
    expect(phoneHomeOf(undefined, COUNTRY_CODES)).toBe("GB");
  });

  it("reads naturally in a sentence", () => {
    expect(countryInText("GB")).toBe("the UK");
    expect(countryInText("PK")).toBe("Pakistan");
  });
});

describe("[DI-03] the clock a UK-time rule is named on", () => {
  it("says UK time at a UK shop and London time at a shop elsewhere (the rule runs on UK time, T-31)", () => {
    expect(ruleClock("GB")).toBe("UK time");
    for (const code of ["SA", "IN", "PK"] as const) expect(ruleClock(code)).toBe("London time");
  });
});
