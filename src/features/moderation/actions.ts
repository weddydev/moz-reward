"use server";

import { appealInput } from "@/lib/moderation/input";
import { defineAction } from "@/server/actionTemplate";
import { requireMarketCustomer } from "@/server/authz";
import { appealDecision } from "@/server/services/moderation";

/**
 * P4-04 the seller's appeal (plan §4.3; D5, D10): 3 a UK day, one per action, within 30 days (the definer checks the
 * seller, the window and the repeat). The report action is `report-action.ts`.
 * P4-10 (FOLLOWUPS P4-A close S6, OSA complaints duty): not behind the `marketplace` flag, so a past decision can be
 * appealed while the Market is off; the account rule (`requireMarketCustomer`) is the same as every Market action's.
 */
export const appealAction = defineAction({
  name: "moderation.appeal",
  input: appealInput,
  authorize: (_input, p) => requireMarketCustomer(p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope) => appealDecision(scope, input),
});
