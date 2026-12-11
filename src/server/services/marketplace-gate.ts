import "server-only";
import { requireMarketCustomer } from "@/server/authz";
import type { Principal } from "@/server/authz/policies";
import type { CustomerScope } from "@/server/authz/scope";
import { AppError } from "@/server/errors";
import { isEnabled } from "./flags";

/**
 * P4-01 (plan §4): every marketplace action and route checks the `marketplace` flag first: off, it answers
 * NOT_FOUND (the Market doesn't exist yet), before any role or data check. On, only a customer account may go on
 * (`requireMarketCustomer`: staff and admin accounts are refused).
 */
export async function assertMarketplaceOn(): Promise<void> {
  if (!(await isEnabled("marketplace"))) throw new AppError("NOT_FOUND");
}

export async function requireMarketplaceCustomer(p: Principal | null): Promise<CustomerScope> {
  await assertMarketplaceOn();
  return requireMarketCustomer(p);
}
