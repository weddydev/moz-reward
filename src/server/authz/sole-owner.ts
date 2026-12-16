import "server-only";
import { isOnlyOwner } from "@/server/repos/account-deletion";
import { mintShopScope } from "./scope";
import type { Principal } from "./policies";

/**
 * Whether the signed-in person is the only owner of a shop that isn't closed, so the account-deletion pages can say
 * "transfer or close the shop first" (P5-01, PRODUCT §17). It only picks the message: `decideAccountDeletion` still
 * refuses every shop role. The scopes are the person's own owner seats (from the session's principal), re-checked by
 * RLS on every read, and never leave this function, because the page asks for no two-step sign-in; only a yes or no
 * comes back. An admin gets the team message, as in `customer_deletion_start`.
 */
export async function isSoleOwner(principal: Principal | null): Promise<boolean> {
  if (!principal || principal.adminRole !== null) return false;
  for (const seat of principal.shopRoles) {
    if (seat.role !== "owner") continue;
    const scope = mintShopScope({
      userId: principal.userId,
      shopId: seat.shopId,
      role: "owner",
    });
    if (await isOnlyOwner(scope)) return true;
  }
  return false;
}
