import "server-only";
import type { GameShop } from "@/features/game/types";
import { planAllows } from "@/lib/plan-state";
import type { CustomerScope } from "@/server/authz/scope";
import { readOwnGameShops } from "@/server/repos/game";

/**
 * The Stack the Gold shop picker (P4-06): the customer's joined shops where the PRODUCT §15 matrix allows game
 * rewards (active, expiring, grace and restricted; a suspended or closed shop is left out). The stored status is
 * exact for those two (an admin sets them, no date moves them), and a lapsing plan only moves between states
 * that both allow it, so no plan read is needed here. P4-07 checks the effective status again when a rewarded
 * game starts.
 */
export async function loadGameShops(scope: CustomerScope): Promise<GameShop[]> {
  const rows = await readOwnGameShops(scope);
  return rows
    .filter((r) => planAllows("game-reward", r.status))
    .map((r) => ({ shopId: r.shopId, name: r.name, logoUrl: r.logoUrl }));
}
