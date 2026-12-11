/**
 * The listing form's server-side schema (P4-01). Every create and edit parses with it; the category is checked
 * against the content setting and the photos against the caller's uploads in the service.
 */
import { z } from "zod";
import { ukPhoneE164 } from "@/lib/shop-settings";
import { AREA_MESSAGES, parseArea } from "./area";
import {
  BUSINESS_ADDRESS_MAX,
  BUSINESS_NAME_MAX,
  DESCRIPTION_MAX,
  LISTING_PHOTOS_MAX,
  PRICE_MAX_PENCE,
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
  photoIds: `Add up to ${String(LISTING_PHOTOS_MAX)} photos.`,
  rulesAccepted: "Please confirm you have read the Marketplace Rules.",
  sellerType: "Choose Private seller or Business.",
  businessName: "Business sellers must give their business name.",
  businessAddress: "Business sellers must give their business address.",
  privateBusiness: "Only Business sellers give a business name and address.",
} as const;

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

const phone = z.string({ error: LISTING_MESSAGES.phone }).transform((value, ctx) => {
  const e164 = value.length <= 40 ? ukPhoneE164(value) : null;
  if (e164) return e164;
  ctx.addIssue({ code: "custom", message: LISTING_MESSAGES.phone });
  return z.NEVER;
});

const fields = {
  title: text(TITLE_MAX, LISTING_MESSAGES.title),
  description: text(DESCRIPTION_MAX, LISTING_MESSAGES.description, true),
  pricePence: z
    .number({ error: LISTING_MESSAGES.pricePence })
    .int({ error: LISTING_MESSAGES.pricePence })
    .min(0, { error: LISTING_MESSAGES.pricePence })
    .max(PRICE_MAX_PENCE, { error: LISTING_MESSAGES.pricePence }),
  category: z
    .string({ error: LISTING_MESSAGES.category })
    .regex(/^[a-z][a-z0-9_]{0,39}$/, { error: LISTING_MESSAGES.category }),
  area: z.string({ error: AREA_MESSAGES.empty }).transform((value, ctx) => {
    const r = parseArea(value);
    if (r.ok) return { label: r.label, district: r.district };
    ctx.addIssue({ code: "custom", message: AREA_MESSAGES[r.reason] });
    return z.NEVER;
  }),
  sellerType: z.enum(SELLER_TYPES, { error: LISTING_MESSAGES.sellerType }),
  businessName: optionalText(BUSINESS_NAME_MAX, LISTING_MESSAGES.businessName),
  businessAddress: optionalText(BUSINESS_ADDRESS_MAX, LISTING_MESSAGES.businessAddress),
  phone,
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

export const listingInput = z.object(fields).strict().transform(withBusiness);

/** Postgres `integer`: the largest version an edit may name. */
const VERSION_MAX = 2 ** 31 - 1;

/**
 * An edit (step D): the same fields, the listing's id and the `version` the form read (a stale one is refused with
 * "changed elsewhere"). The contact number may be left out: the sealed one stays (the form never receives it).
 */
export const listingEditInput = z
  .object({
    ...fields,
    phone: phone.optional(),
    // Left out: the listing keeps its hidden or shown number (no silent un-hide).
    phoneHidden: z.boolean({ error: "Choose whether to hide your number." }).optional(),
    listingId: uuid("Choose a listing."),
    version: z.number().int().min(1).max(VERSION_MAX),
  })
  .strict()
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
