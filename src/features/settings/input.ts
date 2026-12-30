import { z } from "zod";
import { pointInput } from "@/lib/geo-input";
import { AMOUNT_PENCE_MAX, QUICK_PICKS } from "@/lib/requests";
import {
  CLOSURE_NOTE_MAX,
  MAX_CLOSURES,
  MAX_WINDOWS_PER_DAY,
  PROFILE_LIMITS,
} from "@/lib/shop-settings";
import { SOCIAL_LINK_MAX } from "@/lib/social-links";
import { GALLERY_MAX } from "@/lib/uploads";

/**
 * Inputs of the Settings page (P2-05): strict objects, the shop id lower-cased and checked against the session
 * (requireShopRole(['owner'])). Zod bounds only the shape and sizes; the rules (overlaps, VAT check digits, pin
 * distance…) live in src/lib/shop-settings.ts and run in the service, which names the failing field.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());
/** A little slack over each limit so the service, not zod, gives the friendly message. */
const text = (max: number) => z.string().max(max + 20);

export const shopOnlyInput = z.object({ shopId: uuid }).strict();

const profileFields = {
  name: text(PROFILE_LIMITS.name),
  tradingName: text(PROFILE_LIMITS.tradingName),
  category: z.string().max(40),
  description: text(PROFILE_LIMITS.description),
  phone: z.string().max(40),
};

/** `expected`: the profile the form was loaded with, for the stale-tab check (P4-10, FOLLOWUPS L130). */
export const profileInput = z
  .object({ shopId: uuid, ...profileFields, expected: z.object(profileFields).strict() })
  .strict();

export const postcodeInput = z.object({ shopId: uuid, postcode: z.string().max(16) }).strict();

export const locationInput = z
  .object({
    shopId: uuid,
    addressLine1: text(100),
    addressLine2: text(100),
    town: text(100),
    postcode: z.string().max(16),
    pin: pointInput.nullable(),
  })
  .strict();

export const businessInput = z
  .object({ shopId: uuid, googlePlaceId: z.string().max(300), vatNumber: z.string().max(40) })
  .strict();

/** IC-5: a loose ceiling only, the service gives the friendly message. */
export const taxNumberInput = z.object({ shopId: uuid, taxNumber: z.string().max(200) }).strict();

const link = z
  .string()
  .max(SOCIAL_LINK_MAX + 20)
  .optional();

/** fix-qa-1212 Visitor 3: the six social link fields as typed (blank = none); the service checks each. */
export const socialLinksInput = z
  .object({
    shopId: uuid,
    links: z
      .object({
        instagram: link,
        facebook: link,
        tiktok: link,
        whatsapp: link,
        x: link,
        website: link,
      })
      .strict(),
  })
  .strict();

export const quickPicksInput = z
  .object({
    shopId: uuid,
    picks: z
      .array(
        z
          .object({
            label: text(QUICK_PICKS.labelMax),
            // Slack over the largest price in any currency: the service answers with the friendly message.
            pricePence: z
              .number()
              .min(0)
              .max(AMOUNT_PENCE_MAX * 100)
              .nullable(),
          })
          .strict(),
      )
      .max(QUICK_PICKS.max + 4),
  })
  .strict();

const time = z.string().regex(/^\d{2}:\d{2}$/);

export const hoursInput = z
  .object({
    shopId: uuid,
    rows: z
      .array(
        z.object({ weekday: z.number().int().min(1).max(7), opens: time, closes: time }).strict(),
      )
      .max(7 * MAX_WINDOWS_PER_DAY + 7),
  })
  .strict();

export const closuresInput = z
  .object({
    shopId: uuid,
    rows: z
      .array(
        z
          .object({
            date: z.string().max(10),
            note: z
              .string()
              .max(CLOSURE_NOTE_MAX + 20)
              .nullable(),
          })
          .strict(),
      )
      .max(MAX_CLOSURES + 10),
  })
  .strict();

/**
 * Only the switches the owner changed (P3-D close QA Q1): a tab opened before a one-click unsubscribe must not write
 * the weekly email back on when the owner saves another switch. At least one.
 */
export const notificationsInput = z
  .object({
    shopId: uuid,
    notifyRequests: z.boolean().optional(),
    notifyOwnerApprovals: z.boolean().optional(),
    notifyFeedback: z.boolean().optional(),
    weeklyEmail: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.notifyRequests !== undefined ||
      v.notifyOwnerApprovals !== undefined ||
      v.notifyFeedback !== undefined ||
      v.weeklyEmail !== undefined,
    { message: "Nothing to save." },
  );

export const galleryOrderInput = z
  .object({ shopId: uuid, ids: z.array(uuid).max(GALLERY_MAX) })
  .strict();

export const galleryRemoveInput = z.object({ shopId: uuid, galleryId: uuid }).strict();

export const photoRemoveInput = z
  .object({ shopId: uuid, which: z.enum(["logo", "cover"]) })
  .strict();
