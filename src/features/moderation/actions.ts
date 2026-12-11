"use server";

import { appealInput } from "@/lib/moderation/input";
import { defineAction } from "@/server/actionTemplate";
import { requireMarketplaceCustomer } from "@/server/services/marketplace-gate";
import { appealDecision } from "@/server/services/moderation";

/**
 * P4-04 the seller's appeal (plan §4.3; D5, D10): 3 a UK day, one per action, within 30 days (the definer checks the
 * seller, the window and the repeat). The report action is `report-action.ts`.
 */
export const appealAction = defineAction({
  name: "moderation.appeal",
  input: appealInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope) => appealDecision(scope, input),
});
