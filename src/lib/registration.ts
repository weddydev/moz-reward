/**
 * The `/join` application rules (P2-08, PRODUCT §15). Pure: the service runs them on every submit (the form's
 * own checks are only a convenience). Every bad field is reported at once so the form can mark them all.
 * Text is kept as typed (trimmed, inner spaces collapsed): HTML-looking input is stored as text and escaped
 * wherever it is shown, never stripped or interpreted.
 */
import { z } from "zod";
import {
  COUNTRIES,
  type CountryCode,
  isCountryCode,
  normalisePostalCode,
  pinInCountry,
} from "./countries";
import {
  APPLICATION_LIMITS,
  type ApplicationField,
  type ApplicationInput,
  type ApplicationPayload,
  isPlanChoice,
} from "./registration-fields";
import { isShopCategory } from "./shop-categories";
import { phoneE164, validatePin } from "./shop-settings";

export * from "./registration-fields";

/** One message per field, in the form's words (UK English). */
export const APPLICATION_MESSAGES: Record<ApplicationField, string> = {
  country: "Choose the country your shop is in.",
  businessName: "Enter your business name.",
  tradingName: `Keep the trading name to ${String(APPLICATION_LIMITS.tradingName)} characters.`,
  category: "Choose the category that fits your business best.",
  ownerName: "Enter the owner's or main contact's name.",
  email: "Enter a valid email address, like name@example.co.uk.",
  phone: "Enter a UK phone number, like 07911 123456 or 020 7946 0018.",
  addressLine1: "Enter the first line of your address.",
  addressLine2: `Keep this line to ${String(APPLICATION_LIMITS.addressLine)} characters.`,
  town: "Enter your town or city.",
  postcode: "Enter a full UK postcode, like NW1 7JR.",
  pin: "Put the pin on your shop in the UK.",
  googleBusinessLink: "Paste the https link to your Google Business profile or Maps listing.",
  companiesHouseNumber: "Companies House numbers have 8 characters, like 01234567 or SC123456.",
  plan: "Choose a plan.",
  termsAccepted: "Please agree to the Shop Terms and Privacy Policy.",
};

const oneLine = (s: string): string => s.trim().replace(/\s+/g, " ");

/** DI-01: the messages for a shop outside the UK (the UK keeps APPLICATION_MESSAGES). */
export const PIN_REQUIRED = "Place the pin on your shop.";
export const COMPANY_NUMBER_MESSAGE = `Use letters and numbers only, up to ${String(APPLICATION_LIMITS.companyNumberOutsideUk)} characters.`;
const POSTAL_DIGITS: Record<Exclude<CountryCode, "GB">, number> = { SA: 5, IN: 6, PK: 5 };
export const outsideUkMessages = (
  code: Exclude<CountryCode, "GB">,
): { pinOutside: string; postcode: string; phone: string } => {
  const c = COUNTRIES[code];
  const label = c.postal.label === "PIN code" ? c.postal.label : c.postal.label.toLowerCase();
  return {
    pinOutside: `The pin isn't in ${c.name}.`,
    postcode: `Enter a ${String(POSTAL_DIGITS[code])}-digit ${label}, like ${c.postal.example}, or leave it empty.`,
    phone: `Enter a ${c.name} phone number, like ${c.phoneExample}.`,
  };
};

/** Outside the UK: letters, digits, spaces, "-" and "/" (stored upper-cased), up to 30 characters. */
const COMPANY_NUMBER = /^[A-Z0-9][A-Z0-9 /-]*$/;
export function normaliseCompanyNumber(input: string): string | null {
  const v = oneLine(input).toUpperCase();
  if (v.length > APPLICATION_LIMITS.companyNumberOutsideUk) return null;
  return COMPANY_NUMBER.test(v) ? v : null;
}

/** SR-M2: a name is repeated in the confirmation mail an anonymous visitor triggers, so it may carry no link. */
export const NAME_NO_LINK = "Names can't include a web address.";
const LINK_LIKE =
  /:\/\/|\bwww\.|\b[\p{L}\d-]+\.(?:com|net|org|uk|io|co|ly|me|xyz|info|biz|ru|cn|top|app|shop|online|site|link|click|live|example)\b/iu;
export const looksLikeLink = (s: string): boolean => LINK_LIKE.test(s);

const EMAIL = z.email();
/** Trimmed and lower-cased (the 24-hour rule and the rate limit compare it exactly); null when not an email. */
export function normaliseApplicationEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  if (email.length < 3 || email.length > APPLICATION_LIMITS.email) return null;
  return EMAIL.safeParse(email).success ? email : null;
}

/** 8 characters: 8 digits, or a 2-character prefix (SC, NI, OC, R0, …) and 6 digits. Spaces ignored. */
const COMPANIES_HOUSE = /^[A-Z0-9]{2}\d{6}$/;
export function normaliseCompaniesHouseNumber(input: string): string | null {
  const compact = input.replace(/\s+/g, "").toUpperCase();
  return COMPANIES_HOUSE.test(compact) ? compact : null;
}

/** Google's own hosts for a business profile or Maps listing (short links included). */
const GOOGLE_HOSTS = new Set([
  "g.page",
  "g.co",
  "goo.gl",
  "maps.app.goo.gl",
  "google.com",
  "www.google.com",
  "maps.google.com",
  "business.google.com",
  "google.co.uk",
  "www.google.co.uk",
  "maps.google.co.uk",
]);
/** An https link on a Google host with no credentials; null otherwise (an admin opens it, so no other scheme). */
export function validateGoogleBusinessLink(input: string): string | null {
  const raw = input.trim();
  if (raw.length > APPLICATION_LIMITS.googleBusinessLink) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.port !== "" || !GOOGLE_HOSTS.has(url.hostname)) return null;
  return raw;
}

export type ApplicationCheck =
  | { ok: true; value: ApplicationPayload }
  | { ok: false; errors: Partial<Record<ApplicationField, string>> };

/**
 * The shop's country for this request (DI-01): missing = the UK (a page from before DI-01, or one that offers no
 * choice); otherwise an exact code among the `countries` the server allows (the UK alone unless SHOP_COUNTRIES names more).
 * null = refused. Not part of the payload: the service stores it in `applications.country`, the one source the
 * approval copies (security design check DI-01, M2).
 */
export function resolveCountry(
  raw: string | undefined,
  countries: readonly CountryCode[] = ["GB"],
): CountryCode | null {
  const code = raw ?? "GB";
  return isCountryCode(code) && countries.includes(code) ? code : null;
}

/**
 * Every field checked; all failures returned together. `countries` are the ones this request may use (the server's
 * SHOP_COUNTRIES decides, never the form): the UK alone unless SHOP_COUNTRIES names more (DI-01).
 */
export function validateApplication(
  input: ApplicationInput,
  opts: { countries?: readonly CountryCode[] } = {},
): ApplicationCheck {
  const errors: Partial<Record<ApplicationField, string>> = {};
  const fail = (field: ApplicationField): null => {
    errors[field] = APPLICATION_MESSAGES[field];
    return null;
  };
  const required = (field: ApplicationField, value: string, max: number): string => {
    const v = oneLine(value);
    if (v === "" || v.length > max) fail(field);
    return v;
  };
  const optional = (field: ApplicationField, value: string, max: number): string | null => {
    const v = oneLine(value);
    if (v.length > max) fail(field);
    return v === "" ? null : v;
  };

  const noLink = <T extends string | null>(field: ApplicationField, v: T): T => {
    if (v && !errors[field] && looksLikeLink(v)) errors[field] = NAME_NO_LINK;
    return v;
  };

  const country = resolveCountry(input.country, opts.countries) ?? fail("country");
  // An unusable country is reported on its own field; the rest is checked by the UK rules.
  const where: CountryCode = country ?? "GB";
  const abroad = where === "GB" ? null : outsideUkMessages(where);

  const businessName = noLink(
    "businessName",
    required("businessName", input.businessName, APPLICATION_LIMITS.businessName),
  );
  const tradingName = noLink(
    "tradingName",
    optional("tradingName", input.tradingName, APPLICATION_LIMITS.tradingName),
  );
  const category = isShopCategory(input.category) ? input.category : fail("category");
  const ownerName = noLink(
    "ownerName",
    required("ownerName", input.ownerName, APPLICATION_LIMITS.ownerName),
  );
  const email = normaliseApplicationEmail(input.email) ?? fail("email");
  const phone =
    input.phone.length <= APPLICATION_LIMITS.phone ? phoneE164(input.phone, where) : null;
  if (!phone) {
    fail("phone");
    if (abroad) errors.phone = abroad.phone;
  }
  const addressLine1 = required("addressLine1", input.addressLine1, APPLICATION_LIMITS.addressLine);
  const addressLine2 = optional("addressLine2", input.addressLine2, APPLICATION_LIMITS.addressLine);
  const town = required("town", input.town, APPLICATION_LIMITS.town);
  let postcode: string | null = null;
  if (input.postcode.length <= APPLICATION_LIMITS.postcode) {
    postcode =
      abroad && input.postcode.trim() === "" ? null : normalisePostalCode(input.postcode, where);
  }
  if (!abroad) {
    if (!postcode) fail("postcode");
    if (input.pin && !validatePin(input.pin, null).ok) fail("pin");
  } else {
    if (postcode === null && input.postcode.trim() !== "") errors.postcode = abroad.postcode;
    if (!input.pin) errors.pin = PIN_REQUIRED;
    else if (!pinInCountry(input.pin, where)) errors.pin = abroad.pinOutside;
  }

  const link = input.googleBusinessLink.trim();
  const googleBusinessLink =
    link === "" ? null : (validateGoogleBusinessLink(link) ?? fail("googleBusinessLink"));
  const ch = input.companiesHouseNumber.trim();
  const companiesHouseNumber =
    ch === ""
      ? null
      : abroad
        ? (normaliseCompanyNumber(ch) ??
          ((errors.companiesHouseNumber = COMPANY_NUMBER_MESSAGE), null))
        : (normaliseCompaniesHouseNumber(ch) ?? fail("companiesHouseNumber"));
  const plan = isPlanChoice(input.plan) ? input.plan : fail("plan");
  if (!input.termsAccepted) fail("termsAccepted");

  if (
    Object.keys(errors).length > 0 ||
    !country ||
    !category ||
    !email ||
    !phone ||
    (!abroad && !postcode) ||
    !plan
  ) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      businessName,
      tradingName,
      category,
      ownerName,
      email,
      phone,
      addressLine1,
      addressLine2,
      town,
      postcode,
      pin: input.pin,
      googleBusinessLink,
      companiesHouseNumber,
      plan,
    },
  };
}
