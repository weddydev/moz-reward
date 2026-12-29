"use server";

import { reportInput } from "@/lib/moderation/input";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import type { CustomerScope, ShopScope } from "@/server/authz/scope";
import { requireMarketplaceCustomer } from "@/server/services/marketplace-gate";
import { reportContent } from "@/server/services/moderation-report";

/**
 * P4-04 report action (plan §5; D6, D10). zod (reason for the target, details ≤ 500, a Turnstile token) → the
 * reporter's scope (a listing or seller: the marketplace flag and a customer account; an offer: a signed-in customer;
 * feedback: the receiving shop's owner or staff) → Turnstile → 10 an hour and 30 a UK day (fail closed) → the definer
 * → the acknowledgement in the inbox, same transaction. The burst limit stops a flood of Turnstile checks before the
 * counted allowances. Its own module: the Feedback pages offer it, and nothing here reaches a decision, an offer or a
 * claim (COMPLIANCE §1 guard, `src/features/feedback/guard.test.ts`).
 */
export const reportAction = defineAction({
  name: "moderation.report",
  input: reportInput,
  authorize: (input, p): Promise<CustomerScope | ShopScope> =>
    input.kind === "feedback"
      ? requireShopRole(input.shopId, ["owner", "staff"], p)
      : input.kind === "offer"
        ? requireCustomer(p)
        : requireMarketplaceCustomer(p, "moderation.report"),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => reportContent(scope, input, { ip }),
});
