import "server-only";
import { MARKET_UK_ONLY } from "@/lib/marketplace/listing-fields";
import { requireMarketCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { listOwnCountries } from "@/server/repos/memberships";
import { isEnabled } from "./flags";

/**
 * P4-01 (plan §4): every marketplace action and route checks the `marketplace` flag first: off, it answers
 * NOT_FOUND (the Market doesn't exist yet), before any role or data check. On, only a customer account may go on
 * (`requireMarketCustomer`: staff and admin accounts are refused).
 */
export async function assertMarketplaceOn(): Promise<void> {
  if (!(await isEnabled("marketplace"))) throw new AppError("NOT_FOUND");
}

/**
 * IC-4: the Market is UK only, by the customer's shops (never by the `moz-country` cookie, which anyone can change).
 * Every Market action and route is in this list with its gate:
 * - `uk_shops`: looking, selling and reveal; refused for a customer whose current shops are all outside the UK;
 * - `any_shop`: what takes something down or protects someone; open to every customer.
 * Pages: `/market`, a listing, a seller and the sell form ask `marketOpenTo`; My listings and appeals stay open.
 */
export const MARKET_GATES = {
  "market.listings.more": "uk_shops",
  "market.listings.near": "uk_shops",
  "market.reveal": "uk_shops",
  "market.listing.create": "uk_shops",
  "market.listing.edit": "uk_shops",
  "market.listing.renew": "uk_shops",
  "market.uploads.issue": "uk_shops",
  "market.uploads.submit": "uk_shops",
  "market.uploads.state": "uk_shops",
  "market.uploads.preview": "any_shop",
  "market.listing.sold": "any_shop",
  "market.listing.delete": "any_shop",
  "market.listing.phone_hidden": "any_shop",
  "market.seller.block": "any_shop",
  "market.seller.unblock": "any_shop",
  "moderation.report": "any_shop",
} as const satisfies Readonly<Record<string, "uk_shops" | "any_shop">>;
export type MarketAction = keyof typeof MARKET_GATES;

/** Open with no shop yet or one UK shop; closed when every current shop is outside the UK. */
export async function marketOpenTo(scope: CustomerScope): Promise<boolean> {
  const own = await listOwnCountries(scope);
  return own.length === 0 || own.some((s) => s.country === "GB");
}

/** The action's gate for a scope that already passed the flag and the role check. */
export async function assertMarketOpen(scope: CustomerScope, action: MarketAction): Promise<void> {
  if (MARKET_GATES[action] === "uk_shops" && !(await marketOpenTo(scope)))
    throw new AppError("FORBIDDEN", MARKET_UK_ONLY);
}

export async function requireMarketplaceCustomer(
  p: Principal | null,
  action: MarketAction,
): Promise<CustomerScope> {
  await assertMarketplaceOn();
  const scope = await requireMarketCustomer(p);
  await assertMarketOpen(scope, action);
  return scope;
}
