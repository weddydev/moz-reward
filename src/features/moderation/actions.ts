"use server";

import { appealInput, reportInput } from "@/lib/moderation/input";
import { defineAction } from "@/server/actionTemplate";
import { requireCustomer, requireShopRole } from "@/server/authz";
import type { CustomerScope, ShopScope } from "@/server/authz/scope";
import { requireMarketplaceCustomer } from "@/server/services/marketplace-gate";
import { appealDecision, reportContent } from "@/server/services/moderation";

/**
 * P4-04 customer and shop-team moderation actions (plan §4.3, §5; D6, D10). A report: zod (reason for the target,
 * details ≤ 500, a Turnstile token) → the reporter's scope (a listing or seller: the marketplace flag and a customer
 * account; an offer: a signed-in customer; feedback: the receiving shop's owner or staff) → Turnstile → 10 an hour
 * and 30 a UK day (fail closed) → the definer → the acknowledgement in the inbox, same transaction. An appeal: the
 * seller, 3 a UK day. The burst limits stop a flood of Turnstile checks before the counted allowances.
 */
export const reportAction = defineAction({
  name: "moderation.report",
  input: reportInput,
  authorize: (input, p): Promise<CustomerScope | ShopScope> =>
    input.kind === "feedback"
      ? requireShopRole(input.shopId, ["owner", "staff"], p)
      : input.kind === "offer"
        ? requireCustomer(p)
        : requireMarketplaceCustomer(p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => reportContent(scope, input, { ip }),
});

export const appealAction = defineAction({
  name: "moderation.appeal",
  input: appealInput,
  authorize: (_input, p) => requireMarketplaceCustomer(p),
  rateLimit: { max: 10, windowSec: 60, failMode: "closed" },
  handler: (input, scope) => appealDecision(scope, input),
});
