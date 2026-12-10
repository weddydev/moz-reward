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

export const listingInput = z
  .object({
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
    phone: z.string({ error: LISTING_MESSAGES.phone }).transform((value, ctx) => {
      const e164 = value.length <= 40 ? ukPhoneE164(value) : null;
      if (e164) return e164;
      ctx.addIssue({ code: "custom", message: LISTING_MESSAGES.phone });
      return z.NEVER;
    }),
    photoIds: z
      .array(
        z.uuid({ error: LISTING_MESSAGES.photoIds }).transform((s) => s.toLowerCase()),
        {
          error: LISTING_MESSAGES.photoIds,
        },
      )
      .max(LISTING_PHOTOS_MAX, { error: LISTING_MESSAGES.photoIds })
      .refine((ids) => new Set(ids).size === ids.length, { error: LISTING_MESSAGES.photoIds }),
    rulesAccepted: z.literal(true, { error: LISTING_MESSAGES.rulesAccepted }),
  })
  .strict()
  .transform((v, ctx) => {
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
  });

export type ListingInput = z.output<typeof listingInput>;
