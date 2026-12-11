"use server";

import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole, requireMarketCustomer } from "@/server/authz";
import { CUSTOMER_ACTORS } from "@/server/services/admin-customers";
import { clearAgeRefusal, confirmAdult } from "@/server/services/age";
import { clearAgeRefusalInput, confirmAdultInput } from "./input";

/**
 * 18+ confirmation actions (P4-03 plan §4, D4, D7; §9 MUST 6, SHOULD 3). Confirm: a customer account only (the
 * marketplace's customer decision without its flag: staff and admin accounts are refused, §9 MUST 6), 10 an hour per
 * user, failing closed; the definer also refuses a blocked or erased account. Clear: admin Owner or Support, 30 an
 * hour per admin, failing closed, audited with a reason code. Neither logs, audits or returns the month and year.
 */
export const confirmAdultAction = defineAction({
  name: "age.confirm",
  input: confirmAdultInput,
  authorize: (_input, p) => requireMarketCustomer(p),
  rateLimit: { max: 10, windowSec: 3600, failMode: "closed" },
  handler: (input, scope) => confirmAdult(scope, input),
});

export const clearAgeRefusalAction = defineAction({
  name: "age.refusal.clear",
  input: clearAgeRefusalInput,
  authorize: (_input, p) => requireAdminRole(CUSTOMER_ACTORS, p),
  rateLimit: { max: 30, windowSec: 3600, failMode: "closed" },
  handler: (input, scope, { ip }) => clearAgeRefusal(scope, { ...input, ip }),
});
