import { z } from "zod";
import { ADMIN_REASON } from "@/lib/shop-admin";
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
