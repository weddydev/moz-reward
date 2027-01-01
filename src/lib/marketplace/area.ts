/**
 * A listing's area (P4-01, PRODUCT §13, SECURITY §7 data minimisation): a town or a postcode district, never a full
 * address. Client-safe and pure; the server runs it again on every create and edit.
 */
import type { Currency } from "@/lib/money";

/** Longest label we keep (a town, or "Town, DISTRICT"). */
export const AREA_MAX = 40;

export type AreaResult =
  | { ok: true; label: string; district: string | null }
  | { ok: false; reason: "empty" | "full_postcode" | "address" | "invalid" | "too_long" };

/** A UK outward code (postcode district): `NW1`, `E14`, `SW1A`. */
const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/;
/** A full postcode, spaced or not, anywhere in the text. */
const FULL_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
/**
 * A town: Latin letters (accents included), spaces, apostrophes, hyphens, full stops. Street words without a number
 * are accepted (DECISIONS 10 Dec "P4-01 area"): with no digits they can't name an address.
 */
const TOWN = /^\p{Script=Latin}[\p{Script=Latin}\p{M} '’.-]*\p{Script=Latin}\.?$/u;

function town(text: string): boolean {
  return TOWN.test(text);
}

/**
 * `currency` is the listing's: only a price in pounds has a UK district to find. Elsewhere the same letters are a
 * place of that country (Islamabad's G10 isn't Glasgow's), so the label stays and no district is looked up.
 */
export function parseArea(input: string, currency: Currency = "GBP"): AreaResult {
  const found = (district: string) => (currency === "GBP" ? district : null);
  const text = input.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (text === "") return { ok: false, reason: "empty" };
  if (FULL_POSTCODE.test(text)) return { ok: false, reason: "full_postcode" };
  if (text.length > AREA_MAX) return { ok: false, reason: "too_long" };

  const upper = text.toUpperCase();
  if (DISTRICT.test(upper)) return { ok: true, label: upper, district: found(upper) };

  const comma = text.split(",").map((part) => part.trim());
  if (comma.length === 2 && comma[0] && comma[1]) {
    const district = comma[1].toUpperCase();
    if (town(comma[0]) && DISTRICT.test(district)) {
      return { ok: true, label: `${comma[0]}, ${district}`, district: found(district) };
    }
  }

  if (/\d/.test(text)) return { ok: false, reason: "address" };
  if (!town(text)) return { ok: false, reason: "invalid" };
  return { ok: true, label: text, district: null };
}

type AreaMessages = Record<Exclude<AreaResult, { ok: true }>["reason"], string>;

/** The friendly message for each refusal (form field error). */
export const AREA_MESSAGES: AreaMessages = {
  empty: "Add your town or postcode district, for example Camden or NW1.",
  full_postcode:
    "Only the first part of your postcode, please (for example NW1), not the full postcode.",
  address: "Please don't add a house number or street. Your town or postcode district is enough.",
  invalid: "Use a town or postcode district, for example Camden or NW1.",
  too_long: `Keep it to ${String(AREA_MAX)} characters: a town or postcode district, like Camden or NW1.`,
};

/** The same for a price in another currency: that seller is outside the UK, with no postcode district to give (DI-03). */
const AREA_MESSAGES_ABROAD: AreaMessages = {
  empty: "Add your town or district.",
  full_postcode: "Please don't add a postal code. Your town or district is enough.",
  address: "Please don't add a house number or street. Your town or district is enough.",
  invalid: "Use the name of your town or district, in English letters.",
  too_long: `Keep it to ${String(AREA_MAX)} characters: just your town or district.`,
};

export const areaMessages = (currency: Currency): AreaMessages =>
  currency === "GBP" ? AREA_MESSAGES : AREA_MESSAGES_ABROAD;
