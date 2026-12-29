/**
 * The shop countries (DI-01, the international demo; DECISIONS 21 Dec "International demo"). The one registry: every
 * per-country value (name, time zone, money, dialling code, postal code, company number, map) lives here. Client-safe
 * and dependency-free. The UK is always on, the others by `SHOP_COUNTRIES` (IC-1); the server decides which countries a
 * request may use, never the form.
 */
import { COUNTRY_CURRENCIES, type Currency } from "./money";
import { normalisePostcode } from "./postcode";
import { COUNTRY_TIME_ZONES } from "./time";
import type { LngLat } from "./geo";

export const COUNTRY_CODES = ["GB", "SA", "IN", "PK"] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

/** Rough, generous bounding box: catches a pin dropped in the wrong country, not a border dispute. */
type Box = { south: number; north: number; west: number; east: number };

export type Country = {
  name: string;
  timeZone: string;
  currency: Currency;
  dialCode: string;
  postal: {
    label: string;
    /** UK only: the postcode is looked up (postcodes.io) and the pin checked against it. */
    required: boolean;
    example: string;
  };
  companyNumber: { label: string; hint: string };
  /** An example business phone in the country's own format, for the field's message. */
  phoneExample: string;
  centre: LngLat;
  box: Box;
};

export const COUNTRIES: Record<CountryCode, Country> = {
  GB: {
    name: "United Kingdom",
    timeZone: COUNTRY_TIME_ZONES.GB,
    currency: COUNTRY_CURRENCIES.GB,
    dialCode: "+44",
    postal: { label: "Postcode", required: true, example: "NW1 7JR" },
    companyNumber: {
      label: "Companies House number",
      hint: "Optional. Companies House, 8 characters, like 01234567.",
    },
    phoneExample: "07911 123456 or 020 7946 0018",
    centre: { lat: 51.5074, lng: -0.1278 },
    // The same box the UK pin rule has always used (src/lib/shop-settings.ts).
    box: { south: 49.0, north: 61.0, west: -8.8, east: 1.9 },
  },
  SA: {
    name: "Saudi Arabia",
    timeZone: COUNTRY_TIME_ZONES.SA,
    currency: COUNTRY_CURRENCIES.SA,
    dialCode: "+966",
    postal: { label: "Postal code", required: false, example: "12271" },
    companyNumber: {
      label: "Company registration number",
      hint: "Optional. Your Commercial Registration (CR) number.",
    },
    phoneExample: "011 234 5678 or 050 123 4567",
    centre: { lat: 24.7136, lng: 46.6753 },
    box: { south: 16.0, north: 32.3, west: 34.4, east: 55.8 },
  },
  IN: {
    name: "India",
    timeZone: COUNTRY_TIME_ZONES.IN,
    currency: COUNTRY_CURRENCIES.IN,
    dialCode: "+91",
    postal: { label: "PIN code", required: false, example: "110001" },
    companyNumber: {
      label: "Company registration number",
      hint: "Optional. Your company's registration number (CIN), if it has one.",
    },
    phoneExample: "011 2345 6789 or 98765 43210",
    centre: { lat: 28.6139, lng: 77.209 },
    box: { south: 6.5, north: 35.7, west: 68.0, east: 97.5 },
  },
  PK: {
    name: "Pakistan",
    timeZone: COUNTRY_TIME_ZONES.PK,
    currency: COUNTRY_CURRENCIES.PK,
    dialCode: "+92",
    postal: { label: "Postal code", required: false, example: "75500" },
    companyNumber: {
      label: "Company registration number",
      hint: "Optional. Your company's registration number, if it has one.",
    },
    phoneExample: "021 3456 7890 or 0301 2345678",
    centre: { lat: 24.8607, lng: 67.0011 },
    box: { south: 23.6, north: 37.1, west: 60.8, east: 77.9 },
  },
};

/** Exact match only: "sa", " GB" or "US" are not codes. */
export const isCountryCode = (v: unknown): v is CountryCode =>
  typeof v === "string" && (COUNTRY_CODES as readonly string[]).includes(v);

/** The country whose money this is: a listing priced in it reads a number typed without a country code as local. */
export const countryOfCurrency = (currency: Currency): CountryCode =>
  COUNTRY_CODES.find((c) => COUNTRY_CURRENCIES[c] === currency) ?? "GB";

/**
 * IC-1: the countries `SHOP_COUNTRIES` ("SA,IN,PK") switches on, in the registry's order. The UK is always on. A code it
 * doesn't know is dropped, so a bad value never opens anything; the boot and the deploy refuse one (`isCountryList`).
 */
export function countriesOn(list: string | undefined): readonly CountryCode[] {
  const on = (list ?? "").split(",");
  return COUNTRY_CODES.filter((c) => c === "GB" || on.includes(c));
}

/** A valid `SHOP_COUNTRIES`: codes from the registry, comma-separated, without the UK, a repeat or a space. */
export function isCountryList(list: string): boolean {
  const codes = list.split(",");
  return codes.every((c) => isCountryCode(c) && c !== "GB") && new Set(codes).size === codes.length;
}

/** The country's name; anything that isn't a code reads as the UK (every shop before DI-01 is GB). */
export const countryName = (code: string): string =>
  COUNTRIES[isCountryCode(code) ? code : "GB"].name;

/** The country's name inside a sentence: "isn't from the UK", "isn't from India". */
export const countryInText = (code: CountryCode): string =>
  code === "GB" ? "the UK" : COUNTRIES[code].name;

/**
 * The clock a rule that runs on UK time (T-31: streak weeks, analytics days, happy hours saved without a clock) is named on:
 * "UK time" at a UK shop, as today; "London time" at a shop elsewhere, so its owner is told the truth without the
 * word "UK" on their screens (DI-03).
 */
export const ruleClock = (code: CountryCode): string => (code === "GB" ? "UK time" : "London time");

/** The country a number without a country code is read as at a shop: the shop's own while it's allowed, else the UK. */
export const phoneHomeOf = (
  shopCountry: string | undefined,
  allowed: readonly CountryCode[],
): CountryCode =>
  isCountryCode(shopCountry) && allowed.includes(shopCountry) ? shopCountry : "GB";

/** The pin is a finite point inside the country's box. */
export function pinInCountry(pin: LngLat, code: CountryCode): boolean {
  const b = COUNTRIES[code].box;
  return (
    Number.isFinite(pin.lat) &&
    Number.isFinite(pin.lng) &&
    pin.lat >= b.south &&
    pin.lat <= b.north &&
    pin.lng >= b.west &&
    pin.lng <= b.east
  );
}

/** Digits only, per country: Saudi Arabia and Pakistan 5, India 6 (a PIN code). Literal patterns (no RegExp built at
 * run time). */
const POSTAL_SHAPE: Record<Exclude<CountryCode, "GB">, RegExp> = {
  SA: /^\d{5}$/,
  IN: /^\d{6}$/,
  PK: /^\d{5}$/,
};

/** The postal code in the country's shape (spaces ignored; the UK keeps "NW1 7JR" spelling); null otherwise. */
export function normalisePostalCode(input: string, code: CountryCode): string | null {
  if (code === "GB") return normalisePostcode(input);
  const compact = input.replace(/\s+/g, "");
  return POSTAL_SHAPE[code].test(compact) ? compact : null;
}
