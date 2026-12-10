import { notFound } from "next/navigation";
import { GamePage } from "@/features/game/GamePage";
import { requireCustomer } from "@/server/authz";
import { env } from "@/server/env";
import { gateCustomerRoute } from "@/server/portal/gate";
import { isEnabled } from "@/server/services/flags";
import { loadGameShops } from "@/server/services/game";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Stack the Gold" };

/**
 * Stack the Gold `/game` (P4-06, PRODUCT §12): signed-in customers; the shop picker lists their joined shops the
 * §15 matrix allows. While the game is paused (`game_paused` flag) the route is not found and the Wallet hides its
 * card. The test hook (`window.__mozGame`) exists only in the local and test environments.
 */
export default async function Game(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/game");
  const scope = await requireCustomer(principal);
  if (await isEnabled("game_paused")) notFound();
  const shops = await loadGameShops(scope);
  const appEnv = env().APP_ENV;
  return (
    <GamePage
      userId={scope.userId}
      shops={shops}
      testHook={appEnv === "test" || appEnv === "local"}
    />
  );
}
