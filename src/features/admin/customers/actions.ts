"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import {
  blockCustomer,
  CUSTOMER_ACTORS,
  type CustomerSearchResult,
  searchCustomers,
  unblockCustomer,
} from "@/server/services/admin-customers";
import { customerReasonInput, customerSearchInput } from "./input";
import { filtersOf } from "./view";

/**
 * Admin Customers actions (P2-13, PRODUCT §16; plan docs/phases/P2-13-plan.md §1–3). The admin gate
 * (requireAdminRole: MFA session, IP allowlist C-24) allows admin owner and support; the services check the role
 * again and the definers (0068) a third time. Limits fail closed: the search reads personal data, a block ends a
 * customer's sessions. The service has its own per-admin search limit (60 / 10 min, audited refusals).
 */

/** One page of the lookup. What was typed travels in this POST body only. */
export const searchCustomersAction = defineAction({
  name: "admin-customers.search",
  input: customerSearchInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 60, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }): Promise<CustomerSearchResult> =>
    searchCustomers(scope, {
      q: input.q,
      filters: filtersOf(input.filter),
      after: input.after,
      ip,
    }),
});

export const blockCustomerAction = defineAction({
  name: "admin-customers.block",
  input: customerReasonInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => blockCustomer(scope, { ...input, ip }),
});

export const unblockCustomerAction = defineAction({
  name: "admin-customers.unblock",
  input: customerReasonInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => unblockCustomer(scope, { ...input, ip }),
});
