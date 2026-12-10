import { notFound } from "next/navigation";
import { GamePage } from "@/features/game/GamePage";
import { requireCustomer } from "@/server/authz";
import { env } from "@/server/env";
import { gateCustomerRoute } from "@/server/portal/gate";
import { isEnabled } from "@/server/services/flags";
import { loadGameStart } from "@/server/services/game";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Stack the Gold" };

/**
 * Stack the Gold `/game` (P4-06, PRODUCT §12): signed-in customers; the shop picker lists their joined shops the
 * §15 matrix allows, each with what a play there earns and the weekly rank (P4-07, C-306). While the game is paused (`game_paused` flag) the route is not found and the Wallet hides its
 * card. The test hook (`window.__mozGame`) exists only in the local and test environments.
 */
export default async function Game(): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/game");
  const scope = await requireCustomer(principal);
  if (await isEnabled("game_paused")) notFound();
  // Team roles: a shop's team plays there for the board only (no self-award, PRODUCT §16).
  const start = await loadGameStart(
    scope,
    (principal?.shopRoles ?? []).map((r) => r.shopId),
  );
  const appEnv = env().APP_ENV;
  return (
    <GamePage
      userId={scope.userId}
      start={start}
      testHook={appEnv === "test" || appEnv === "local"}
    />
  );
}
