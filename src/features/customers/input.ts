import { z } from "zod";
import {
  CUSTOMER_PAGE_MAX,
  CUSTOMER_SEGMENTS,
  CUSTOMER_SORTS,
  MEMBER_NOTE_MAX,
} from "@/lib/customers";
import { refineStepUpProof, stepUpProofFields } from "@/lib/step-up-proof";
import { SEARCH_INPUT_MAX } from "@/server/services/customer-search";

/**
 * Inputs of the Customers page's actions (P2-03): strict objects, ids lower-cased. The shop is always an input
 * checked against the session (requireShopRole); a member is named by membership id, never by user id.
 */
/** Postgres's largest integer: the "visits" sort's column. */
const VISITS_MAX = 2_147_483_647;
const uuid = z.uuid().transform((id) => id.toLowerCase());

/**
 * The last row's sort value: a time in microseconds (17 digits reach the year 5138) or a visit count. Anything longer
 * would overflow in the database and end as an unexpected error.
 */
const cursor = z
  .object({ num: z.string().regex(/^\d{1,17}$/), id: uuid })
  .strict()
  .nullable();

export const directoryInput = z
  .object({
    shopId: uuid,
    segment: z.enum(CUSTOMER_SEGMENTS),
    sort: z.enum(CUSTOMER_SORTS),
    // A phone number may be typed here: it travels in the POST body only, never in a URL.
    q: z.string().max(SEARCH_INPUT_MAX),
    after: cursor,
    limit: z.number().int().min(1).max(CUSTOMER_PAGE_MAX),
  })
  .strict()
  .refine((d) => d.sort !== "visits" || Number(d.after?.num ?? 0) <= VISITS_MAX, {
    path: ["after"],
  });

export const memberInput = z.object({ shopId: uuid, membershipId: uuid }).strict();

export const noteInput = z
  .object({
    shopId: uuid,
    membershipId: uuid,
    // Counted in characters by the service (and the database); this bound only stops absurd bodies.
    body: z.string().max(MEMBER_NOTE_MAX * 4),
  })
  .strict();

export const stepUpInput = z
  .object({
    shopId: uuid,
    ...stepUpProofFields,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit code.")
      .optional(),
  })
  .strict()
  .superRefine(refineStepUpProof);

export const shopInput = z.object({ shopId: uuid }).strict();

export const exportInput = z.object({ shopId: uuid, exportId: uuid }).strict();
