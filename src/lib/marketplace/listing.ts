/**
 * The listing form's server-side schema (P4-01). Every create and edit parses with it; the category is checked
 * against the content setting and the photos against the caller's uploads in the service.
 */
import { z } from "zod";
import { COUNTRIES, COUNTRY_CODES, type CountryCode, countryOfCurrency } from "@/lib/countries";
import {
  COUNTRY_CURRENCIES,
  type Currency,
  CURRENCY_INFO,
  formatMoneyShort,
  LISTING_PRICE_MAX,
} from "@/lib/money";
import { phoneE164 } from "@/lib/shop-settings";
import { AREA_MAX, areaMessages, parseArea } from "./area";
import {
  BUSINESS_ADDRESS_MAX,
  BUSINESS_NAME_MAX,
  DESCRIPTION_MAX,
  LISTING_PHOTOS_MAX,
  SELLER_TYPES,
  TITLE_MAX,
} from "./listing-fields";

export * from "./listing-fields";

export const LISTING_MESSAGES = {
  title: `Give it a title of up to ${String(TITLE_MAX)} characters.`,
  description: `Describe it in up to ${String(DESCRIPTION_MAX).replace(/\B(?=(\d{3})+$)/, ",")} characters.`,
  pricePence: "Enter a price in pounds and pence (0 for free), up to £100,000.",
  category: "Choose a category.",
  phone: "Enter a UK phone number buyers can call.",
  currency: "Choose a currency from the list.",
  photoIds: `Add up to ${String(LISTING_PHOTOS_MAX)} photos.`,
  rulesAccepted: "Please confirm you have read the Marketplace Rules.",
  sellerType: "Choose Private seller or Business.",
  businessName: "Business sellers must give their business name.",
  businessAddress: "Business sellers must give their business address.",
  privateBusiness: "Only Business sellers give a business name and address.",
} as const;

/** DI-03: the price message in the listing's own currency, with that currency's cap. */
export const priceMessage = (currency: Currency): string =>
  currency === "GBP"
    ? LISTING_MESSAGES.pricePence
    : `Enter a price in ${CURRENCY_INFO[currency].sign} (0 for free), up to ${formatMoneyShort(LISTING_PRICE_MAX[currency], currency)}.`;

/** DI-03: the phone message where numbers from all four countries are taken. */
const phoneMessage = (home: CountryCode): string =>
  home === "GB"
    ? LISTING_MESSAGES.phone
    : `Enter a phone number buyers can call, like ${COUNTRIES[home].phoneExample}.`;

/** Longest contact number as typed (spaces and all). */
const PHONE_INPUT_MAX = 40;

/**
 * A contact number as E.164 (DI-03): one without a country code is read in the currency's own country; one typed with
 * a code (+ or 00) may be from any of the four. The service takes the non-UK ones only while their country is on
 * (`contactPhoneAllowed`).
 */
function contactPhone(input: string, home: CountryCode): string | null {
  const own = phoneE164(input, home);
  if (own || !/^\s*(\+|00)/.test(input)) return own;
  for (const c of COUNTRY_CODES) {
    const e164 = phoneE164(input, c);
    if (e164) return e164;
  }
  return null;
}

export const contactPhoneAllowed = (e164: string, countries: readonly CountryCode[]): boolean =>
  countries.some((c) => phoneE164(e164, c) !== null);

/** A listing may be priced in the currency of any country in play: pounds only while just the UK is on. */
export const currencyAllowed = (currency: Currency, countries: readonly CountryCode[]): boolean =>
  countries.some((c) => COUNTRY_CURRENCIES[c] === currency);

/**
 * Control characters, bidi overrides and zero-width characters (spoofing) are refused; the zero-width joiner stays
 * (emoji). Tabs and line breaks are whitespace, folded below (a description keeps its line breaks). RTL text is fine.
 */

const CONTROL =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;

const chars = (s: string): number => Array.from(s).length;
const oneLine = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();
const multiLine = (s: string): string =>
  s
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const text = (max: number, message: string, multi = false) =>
  z
    .string({ error: message })
    // A cap on the raw string first, so normalising never runs over an outsized input (review L9).
    .max(max * 4, { error: message })
    .refine((s) => !CONTROL.test(s), { error: message })
    .transform(multi ? multiLine : oneLine)
    .refine((s) => chars(s) >= 1 && chars(s) <= max, { error: message });

const optionalText = (max: number, message: string) =>
  z
    .string({ error: message })
    .max(max * 2, { error: message })
    .refine((s) => !CONTROL.test(s), { error: message })
    .transform(oneLine)
    .refine((s) => chars(s) <= max, { error: message })
    .optional();

const uuid = (message: string) => z.uuid({ error: message }).transform((s) => s.toLowerCase());

const phoneIn = (currency: Currency) => {
  const home = countryOfCurrency(currency);
  const error = phoneMessage(home);
  return z
    .string({ error })
    .max(PHONE_INPUT_MAX, { error })
    .transform((value, ctx) => {
      const e164 = contactPhone(value, home);
      if (e164) return e164;
      ctx.addIssue({ code: "custom", message: error });
      return z.NEVER;
    });
};

/** Whole minor units from 0 (free) to the currency's cap. */
const priceIn = (currency: Currency) => {
  const error = priceMessage(currency);
  return z
    .number({ error })
    .int({ error })
    .min(0, { error })
    .max(LISTING_PRICE_MAX[currency], { error });
};

/** The area, refused in the words that fit where the listing's currency is from. */
const areaIn = (currency: Currency) => {
  const messages = areaMessages(currency);
  return (
    z
      .string({ error: messages.empty })
      // As `text`: a cap on the raw string, with room for the spaces `parseArea` folds.
      .max(AREA_MAX * 4, { error: messages.too_long })
      .transform((value, ctx) => {
        const r = parseArea(value);
        if (r.ok) return { label: r.label, district: r.district };
        ctx.addIssue({ code: "custom", message: messages[r.reason] });
        return z.NEVER;
      })
  );
};

const fields = {
  title: text(TITLE_MAX, LISTING_MESSAGES.title),
  description: text(DESCRIPTION_MAX, LISTING_MESSAGES.description, true),
  category: z
    .string({ error: LISTING_MESSAGES.category })
    .regex(/^[a-z][a-z0-9_]{0,39}$/, { error: LISTING_MESSAGES.category }),
  sellerType: z.enum(SELLER_TYPES, { error: LISTING_MESSAGES.sellerType }),
  businessName: optionalText(BUSINESS_NAME_MAX, LISTING_MESSAGES.businessName),
  businessAddress: optionalText(BUSINESS_ADDRESS_MAX, LISTING_MESSAGES.businessAddress),
  /** P4-03 (plan §5.1): "Hide my number" — buyers see "The seller has hidden their number" instead of Reveal. */
  phoneHidden: z.boolean({ error: "Choose whether to hide your number." }).default(false),
  photoIds: z
    .array(uuid(LISTING_MESSAGES.photoIds), { error: LISTING_MESSAGES.photoIds })
    .max(LISTING_PHOTOS_MAX, { error: LISTING_MESSAGES.photoIds })
    .refine((ids) => new Set(ids).size === ids.length, { error: LISTING_MESSAGES.photoIds }),
  rulesAccepted: z.literal(true, { error: LISTING_MESSAGES.rulesAccepted }),
};

type BusinessFields = {
  sellerType: (typeof SELLER_TYPES)[number];
  businessName?: string | undefined;
  businessAddress?: string | undefined;
};

/** Business name and address: both required for a Business seller, neither sent by a private one. */
function withBusiness<T extends BusinessFields>(
  v: T,
  ctx: z.RefinementCtx,
): Omit<T, "businessName" | "businessAddress"> & {
  business: { name: string; address: string } | null;
} {
  const { businessName, businessAddress, ...rest } = v;
  if (v.sellerType === "private") {
    if (businessName || businessAddress) {
      ctx.addIssue({
        code: "custom",
        path: ["businessName"],
        message: LISTING_MESSAGES.privateBusiness,
      });
      return z.NEVER;
    }
    return { ...rest, business: null };
  }
  if (!businessName) {
    ctx.addIssue({
      code: "custom",
      path: ["businessName"],
      message: LISTING_MESSAGES.businessName,
    });
    return z.NEVER;
  }
  if (!businessAddress) {
    ctx.addIssue({
      code: "custom",
      path: ["businessAddress"],
      message: LISTING_MESSAGES.businessAddress,
    });
    return z.NEVER;
  }
  return { ...rest, business: { name: businessName, address: businessAddress } };
}

/**
 * DI-03: the seller picks the currency on the form, and the price cap, the messages and the reading of a local phone
 * number follow it. One strict object per code, so an unknown code is refused; none at all is pounds (every form
 * while just the UK is on). Whether a non-UK currency or number may be used at all is the service's check.
 */
const createIn = <C extends Currency>(currency: C) =>
  z
    .object({
      ...fields,
      currency: z.literal(currency),
      area: areaIn(currency),
      pricePence: priceIn(currency),
      phone: phoneIn(currency),
    })
    .strict();
const CURRENCY_ERROR = { error: LISTING_MESSAGES.currency } as const;

export const listingInput = z
  .discriminatedUnion(
    "currency",
    [
      createIn("GBP").extend({ currency: z.literal("GBP").optional() }),
      createIn("SAR"),
      createIn("INR"),
      createIn("PKR"),
    ],
    CURRENCY_ERROR,
  )
  .transform(withBusiness);

/** Postgres `integer`: the largest version an edit may name. */
const VERSION_MAX = 2 ** 31 - 1;

/**
 * An edit (step D): the same fields, the listing's id and the `version` the form read (a stale one is refused with
 * "changed elsewhere"). The contact number may be left out: the sealed one stays (the form never receives it).
 */
const editIn = <C extends Currency>(currency: C) =>
  z
    .object({
      ...fields,
      /** The listing's own currency, as the form read it: it never changes (the service compares it with the row). */
      currency: z.literal(currency),
      area: areaIn(currency),
      pricePence: priceIn(currency),
      phone: phoneIn(currency).optional(),
      // Left out: the listing keeps its hidden or shown number (no silent un-hide).
      phoneHidden: z.boolean({ error: "Choose whether to hide your number." }).optional(),
      listingId: uuid("Choose a listing."),
      version: z.number().int().min(1).max(VERSION_MAX),
    })
    .strict();

export const listingEditInput = z
  .discriminatedUnion(
    "currency",
    [
      editIn("GBP").extend({ currency: z.literal("GBP").optional() }),
      editIn("SAR"),
      editIn("INR"),
      editIn("PKR"),
    ],
    CURRENCY_ERROR,
  )
  .transform(withBusiness);

/** One of the caller's listings (renew, mark sold, delete). */
export const listingRef = z.object({ listingId: uuid("Choose a listing.") }).strict();

/** P4-03 (plan §5.1): My listings' "Number shown / hidden" switch. */
export const listingPhoneHiddenInput = z
  .object({
    listingId: uuid("Choose a listing."),
    hidden: z.boolean({ error: "Choose whether to hide your number." }),
  })
  .strict();
export type ListingPhoneHiddenInput = z.output<typeof listingPhoneHiddenInput>;

export type ListingInput = z.output<typeof listingInput>;
export type ListingEditInput = z.output<typeof listingEditInput>;
