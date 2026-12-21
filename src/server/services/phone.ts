import "server-only";
import { createHmac } from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import type { MobileRefusal } from "@/lib/mobile-copy";

/**
 * Customer phone numbers (PRODUCT §3, SECURITY §7, P1-04; DI-02). A mobile from an allowed country: its calling code is
 * one of ours and libphonenumber's full metadata says exactly "mobile". The UK rule stays on +44 (which also covers
 * the Crown Dependencies' 07 ranges, DECISIONS 17 Nov); Saudi Arabia, India and Pakistan only while the caller allows
 * them (demo mode; the switch is read by the action, never here). Stored as E.164, sealed with `sealField`, and looked
 * up by a blind index (HMAC-SHA256 with the "blind-index" purpose key, never `BLIND_INDEX_KEY` itself). Server only:
 * the full metadata is far too big for the browser, which checks nothing beyond "required". The input is personal
 * data: it never goes into a result, an error or a log.
 */

/** Longest sensible way to write a mobile ("+44 (0)7400 123 456" is 20); checked before parsing. */
const MAX_INPUT = 20;

export type MobileParse =
  { ok: true; e164: string; country: CountryCode } | { ok: false; reason: MobileRefusal };

export type MobileRule = {
  /** The country a number without a country code is read as; not allowed → GB. */
  defaultCountry: CountryCode;
  allowed: readonly CountryCode[];
};

/** Arabic-Indic, Extended Arabic-Indic and full-width digits (and the full-width plus) as ASCII, one for one. */
const asciiDigits = (s: string): string =>
  s
    .replace(/[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g, (d) => {
      const c = d.charCodeAt(0);
      return String(c - (c >= 0xff10 ? 0xff10 : c >= 0x06f0 ? 0x06f0 : 0x0660));
    })
    .replace(/\uFF0B/g, "+");

/** Digits and plus only: how the number starts, whatever brackets or spaces surround it. */
const startOf = (raw: string): "international" | "zero" | "digit" => {
  const compact = raw.replace(/[^\d+]/g, "");
  if (compact.startsWith("+") || compact.startsWith("00")) return "international";
  return compact.startsWith("0") ? "zero" : "digit";
};

function mobileIn(
  raw: string,
  defaultCountry: CountryCode,
  allowed: readonly CountryCode[],
): { e164: string; country: CountryCode } | null {
  // "+44 (0)7…" is a common way to write UK numbers; the (0) is the trunk prefix, not a digit.
  const parsed = parsePhoneNumberFromString(raw.replace(/\(0\)/g, ""), {
    defaultCountry,
    extract: false,
  });
  if (!parsed || parsed.ext || !parsed.isValid() || parsed.getType() !== "MOBILE") return null;
  const country = allowed.find((c) => COUNTRIES[c].dialCode === `+${parsed.countryCallingCode}`);
  return country ? { e164: parsed.number, country } : null;
}

/**
 * The one mobile rule. A number without a country code is read as the default country's; when it isn't one there but
 * would be in another allowed country, the reason is "country-code" (ask for the code) rather than "not-mobile".
 */
export function parseMobile(input: string, { defaultCountry, allowed }: MobileRule): MobileParse {
  const raw = asciiDigits(input.trim());
  if (!raw || raw.length > MAX_INPUT) return { ok: false, reason: "not-mobile" };
  const home = allowed.includes(defaultCountry) ? defaultCountry : "GB";
  const found = mobileIn(raw, home, allowed);
  if (found) return { ok: true, ...found };
  const elsewhere =
    startOf(raw) !== "international" &&
    allowed.some((c) => c !== home && mobileIn(raw, c, allowed) !== null);
  return { ok: false, reason: elsewhere ? "country-code" : "not-mobile" };
}

/**
 * The number typed on a shop's join sheet, read as the shop's country. "07400 123456" is a mobile both in the UK and,
 * with the trunk 0, in India: at a shop outside the UK a number starting with one 0 that is also a UK mobile is refused
 * until the country code says which, so a UK visitor's number is never stored as a stranger's Indian one (security
 * design check DI-02, item 2).
 */
export function parseJoinMobile(input: string, rule: MobileRule): MobileParse {
  const parsed = parseMobile(input, rule);
  if (!parsed.ok || parsed.country === "GB") return parsed;
  const raw = asciiDigits(input.trim());
  return startOf(raw) === "zero" && mobileIn(raw, "GB", ["GB"])
    ? { ok: false, reason: "country-code" }
    : parsed;
}

/** UK numbers only. DI-02 step B moves the last callers (Me, recovery, admin and staff search) to `parseMobile`. */
export const parseUkMobile = (input: string): MobileParse =>
  parseMobile(input, { defaultCountry: "GB", allowed: ["GB"] });

/** "+447700900123" → "07700 900123": a UK number as people write it (P4-03 reveal); E.164 comes back unchanged otherwise. */
export function formatUkNational(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (parsed?.countryCallingCode === "44") return parsed.formatNational();
  return e164;
}

/** "+447400123456" → "07••• •••456": what staff see unless they choose to reveal (P2 CRM). */
export function maskPhone(e164: string): string {
  const national = e164.startsWith("+44") ? `0${e164.slice(3)}` : e164;
  return `${national.slice(0, 2)}••• •••${national.slice(-3)}`;
}

/** Hex HMAC-SHA256 of the E.164 number under `key` (the "blind-index" purpose key in production code). */
export function phoneBlindIndexWith(key: Buffer, e164: string): string {
  return createHmac("sha256", key).update(e164, "utf8").digest("hex");
}
