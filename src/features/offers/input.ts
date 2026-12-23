import { z } from "zod";
import { BANNER_SPEC } from "@/lib/offers/banner-spec";
import {
  codePoints,
  OFFER_AUDIENCES,
  OFFER_KINDS,
  OFFER_LIMITS,
  OFFER_SEGMENTS,
} from "@/lib/offers/rules";
import { ISO_INSTANT_MAX } from "@/lib/time";

/**
 * Inputs of the offer actions (P3-04). Strict objects, ids lower-cased; the shop is checked against the session.
 * Lengths count code points (as the `offers_text_lengths` CHECK). `kind` exists only on create, so an edit that
 * tries to change it is refused here (and by `offers_guard`). The segment list is P2-03's builders only.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

/** A code point is at most two UTF-16 units, so this raw cap never refuses a text the code-point rule accepts. */
const rawCap = (max: number) =>
  [max * 2, { error: `Use ${String(max)} characters or fewer.`, abort: true }] as const;

export const offerText = (max: number, label: string): z.ZodString =>
  z
    .string()
    .trim()
    .min(1, `Add ${label}.`)
    .max(...rawCap(max))
    .refine((s) => codePoints(s) <= max, `Use ${String(max)} characters or fewer.`);

export const TERMS_INPUT = z
  .string()
  .trim()
  .max(...rawCap(OFFER_LIMITS.terms))
  .refine(
    (s) => codePoints(s) <= OFFER_LIMITS.terms,
    `Use ${String(OFFER_LIMITS.terms)} characters or fewer.`,
  )
  .transform((s) => (s === "" ? null : s));

const instant = z.iso
  .datetime({ offset: true })
  .max(ISO_INSTANT_MAX)
  .transform((s) => new Date(s));

const fields = {
  shopId: uuid,
  title: offerText(OFFER_LIMITS.title, "a title"),
  description: offerText(OFFER_LIMITS.description, "a description"),
  terms: TERMS_INPUT,
  bannerUploadId: uuid.nullable(),
  /** "now" or an ISO instant (a Drop ignores it: it starts when published). */
  startsAt: z.union([z.literal("now"), instant]),
  endsAt: instant.nullable(),
  audience: z.enum(OFFER_AUDIENCES),
  audienceSegment: z.enum(OFFER_SEGMENTS).nullable(),
  ageRestricted: z.boolean(),
  claimsPerCustomer: z.number().int().min(1).max(OFFER_LIMITS.claimsMax),
  stockLimit: z.number().int().min(1).max(OFFER_LIMITS.stockMax).nullable(),
  notify: z.boolean(),
};

const SEGMENT_NEEDED = "Choose which customers see it.";

/** A segment audience names one segment; any other audience names none. */
const audienceShape = (v: { audience: string; audienceSegment: string | null }): boolean =>
  (v.audience === "segment") === (v.audienceSegment !== null);

export const createOfferInput = z
  .object({ ...fields, kind: z.enum(OFFER_KINDS), publish: z.boolean() })
  .strict()
  .refine(audienceShape, { message: SEGMENT_NEEDED, path: ["audienceSegment"] });

export const updateOfferInput = z
  .object({ ...fields, offerId: uuid })
  .strict()
  .refine(audienceShape, { message: SEGMENT_NEEDED, path: ["audienceSegment"] });

/** P3-06: a private offer to one member or a segment (it starts when sent). */
export const privateOfferInput = z
  .object({
    shopId: uuid,
    title: fields.title,
    description: fields.description,
    terms: fields.terms,
    endsAt: instant,
    ageRestricted: z.boolean(),
    target: z.union([
      z.object({ membershipId: uuid }).strict(),
      z.object({ segment: z.enum(OFFER_SEGMENTS) }).strict(),
    ]),
  })
  .strict();

export const offerIdInput = z.object({ shopId: uuid, offerId: uuid }).strict();

/** The banner builder's render (P3-04 step C): the shop and the banner spec (template, overlay, style). */
export const renderBannerInput = z.object({ shopId: uuid, spec: BANNER_SPEC }).strict();
