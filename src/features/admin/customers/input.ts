import { z } from "zod";
import { ADMIN_REASON } from "@/lib/shop-admin";
import { refineStepUpProof, stepUpProofFields } from "@/lib/step-up-proof";
import { CUSTOMER_FILTERS, CUSTOMER_SEARCH_MAX } from "./view";

/**
 * Inputs of the admin Customers actions (P2-13; plan docs/phases/P2-13-plan.md §1–3): strict objects, ids
 * lower-cased. The search text may be an email or a phone number, so it travels in the POST body only, never in a
 * URL (the shop directory's rule, P2-03).
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

/** The keyset cursor the last page returned (the sort name + the account id). */
const cursor = z
  .object({ name: z.string().max(400), id: uuid })
  .strict()
  .nullable();

export const customerSearchInput = z
  .object({
    q: z.string().max(CUSTOMER_SEARCH_MAX * 2),
    filter: z.enum(CUSTOMER_FILTERS).or(z.literal("")),
    after: cursor,
  })
  .strict();

// A loose ceiling only: the service gives the reason's length rule its own message.
export const customerReasonInput = z
  .object({ userId: uuid, reason: z.string().max(ADMIN_REASON.max * 2) })
  .strict();

/** The recovery form's shop picker: the shop's name or code as typed. */
export const recoveryShopSearchInput = z.object({ q: z.string().max(80) }).strict();

// Loose ceilings only: the service gives each proof its own message (and one generic one for a mismatch).
export const openRecoveryInput = z
  .object({
    memberId: z.string().max(32),
    phone: z.string().max(32),
    shopId: z.string().max(64),
    newEmail: z.string().max(320),
  })
  .strict();

export const recoveryIdInput = z.object({ recoveryId: uuid }).strict();

export const stepUpRecoveryInput = z
  .object({ recoveryId: uuid, ...stepUpProofFields })
  .strict()
  .superRefine(refineStepUpProof);

export const dataRequestInput = z
  .object({ userId: uuid, kind: z.enum(["export", "deletion"]) })
  .strict();

/** P5-01 (C-314): move one complaint forward. */
export const complaintProgressInput = z
  .object({ id: uuid, to: z.enum(["acknowledged", "closed"]) })
  .strict();

export const stepUpEraseInput = z
  .object({ userId: uuid, ...stepUpProofFields })
  .strict()
  .superRefine(refineStepUpProof);

/** The member ID typed to confirm (the email address for an account that never joined a shop). */
export const eraseInput = z.object({ userId: uuid, memberId: z.string().max(320) }).strict();
