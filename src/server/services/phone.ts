import "server-only";
import { createHmac } from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { COUNTRIES, COUNTRY_CODES, type CountryCode } from "@/lib/countries";
import type { MobileRefusal } from "@/lib/mobile-copy";

/**
 * Customer phone numbers (PRODUCT §3, SECURITY §7, P1-04; DI-02). A mobile from an allowed country: its calling code is
 * one of ours and libphonenumber's full metadata says exactly "mobile". The UK rule stays on +44 (which also covers
 * the Crown Dependencies' 07 ranges, DECISIONS 17 Nov); Saudi Arabia, India and Pakistan only while the caller allows
 * them (SHOP_COUNTRIES; the switch is read by the action, never here). Stored as E.164, sealed with `sealField`, and looked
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

/** "+447700900123" → "07700 900123": a UK number as people write it (P4-03 reveal); E.164 comes back unchanged otherwise. */
export function formatUkNational(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (parsed?.countryCallingCode === "44") return parsed.formatNational();
  return e164;
}

/** One of ours outside the UK, parsed; null for a UK number and for anything else. */
function parseForeign(e164: string) {
  const parsed = parsePhoneNumberFromString(e164);
  const ours =
    parsed &&
    COUNTRY_CODES.some(
      (c) => c !== "GB" && COUNTRIES[c].dialCode === `+${parsed.countryCallingCode}`,
    );
  return ours ? parsed : null;
}

/**
 * What Me → Edit profile starts from: a UK number in national form, any other with its country code, so that reading
 * it back (default country GB) can only give the same number. "+917400123456" shown as "074001 23456" would come back
 * as the UK's +447400123456 (security design check DI-02, item 1). `updateOwnProfile` compares with this same text.
 */
export function phoneForEdit(e164: string): string {
  return parseForeign(e164)?.formatInternational() ?? formatUkNational(e164);
}

/** A revealed member number for the shop's team, with its country code: "+44 7400 123456", "+966 50 123 4567". */
export function formatRevealed(e164: string): string {
  const uk = /^\+44(\d{4})(\d{6})$/.exec(e164);
  return uk ? `+44 ${uk[1]} ${uk[2]}` : (parseForeign(e164)?.formatInternational() ?? e164);
}

/**
 * "+447400123456" → "07••• •••456": what an admin sees of a member's number. Outside the UK the country code comes
 * first and the national form is masked: "+91 07••• •••456".
 */
export function maskPhone(e164: string): string {
  const foreign = parseForeign(e164);
  const code = foreign ? `+${foreign.countryCallingCode} ` : "";
  const national = foreign
    ? foreign.formatNational().replace(/\D/g, "")
    : e164.startsWith("+44")
      ? `0${e164.slice(3)}`
      : e164;
  return `${code}${national.slice(0, 2)}••• •••${national.slice(-3)}`;
}

/** Hex HMAC-SHA256 of the E.164 number under `key` (the "blind-index" purpose key in production code). */
export function phoneBlindIndexWith(key: Buffer, e164: string): string {
  return createHmac("sha256", key).update(e164, "utf8").digest("hex");
}
