/**
 * What the mobile-number fields say (DI-02; the rule itself is `parseMobile`, server only). Pure and client-safe.
 * With the UK the only country on offer (IC-1) the words are exactly today's.
 */
import { COUNTRIES, COUNTRY_CODES, type CountryCode, countryInText } from "./countries";

export const UK_MOBILE_ONLY =
  "Please enter a UK mobile number, like 07400 123456. We can't take numbers from other countries yet.";
/** "a, b or c". */
const orList = (items: readonly string[]): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;
/** Only the countries that are on are named (IC-1). */
const mobileFrom = (allowed: readonly CountryCode[]): string =>
  `Enter a mobile number from ${orList(allowed.map(countryInText))}.`;
/** A number typed without its country code that isn't, or may not be, from the shop's country. */
const codeNeeded = (allowed: readonly CountryCode[]): string =>
  `Include your country code (${orList(allowed.map((c) => COUNTRIES[c].dialCode))}), so we know which country your number is from.`;

/** The two with all four countries on. */
export const DEMO_MOBILE_ONLY = mobileFrom(COUNTRY_CODES);
export const COUNTRY_CODE_NEEDED = codeNeeded(COUNTRY_CODES);

/** The same for support, who type a customer's number into the admin lookup or a recovery (read as the UK's). */
export const ADMIN_CODE_HINT = "Include the country code for numbers outside the UK.";

/** Why `parseMobile` refused a number. Never carries the number itself. */
export type MobileRefusal = "not-mobile" | "country-code";

export function mobileRefusalMessage(
  reason: MobileRefusal,
  allowed: readonly CountryCode[],
): string {
  if (!allowed.some((c) => c !== "GB")) return UK_MOBILE_ONLY;
  return reason === "country-code" ? codeNeeded(allowed) : mobileFrom(allowed);
}

/**
 * The field's label, "empty" message and hint. `home`: the country a number without a code is read as, in a sentence
 * ("the UK", "Saudi Arabia"); null = UK numbers only.
 */
export function mobileFieldCopy(home: string | null): {
  label: string;
  empty: string;
  codeHint: string | null;
} {
  return home === null
    ? { label: "UK mobile number", empty: "Please enter your UK mobile number.", codeHint: null }
    : {
        label: "Mobile number",
        empty: "Please enter your mobile number.",
        codeHint: `Include your country code if your number isn't from ${home}.`,
      };
}
