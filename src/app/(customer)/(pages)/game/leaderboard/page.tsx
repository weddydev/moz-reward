import Link from "next/link";
import { notFound } from "next/navigation";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { buttonClasses } from "@/components/ui/button-classes";
import { EmptyState } from "@/components/ui/EmptyState";
import { GameBoardView } from "@/features/game/GameBoardView";
import { GAME_RULES_PATH } from "@/lib/legal-paths";
import { requireCustomer } from "@/server/authz";
import { gateCustomerRoute } from "@/server/portal/gate";
import { limitOrThrow, userKey } from "@/server/security/rate-limit";
import { isEnabledForRequest } from "@/server/services/flags-request";
import { loadGameBoard, loadGameShops } from "@/server/services/game";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Leaderboard" };

/**
 * Stack the Gold leaderboard `/game/leaderboard?shop=` (P4-07, PRODUCT §12): a joined shop's weekly board (the
 * first joined shop when none or another is asked for; a shop the customer isn't a member of is never read). Hidden
 * with the game (`game_paused`). The read counts against SECURITY §6's board limit (120 / min / user, the board
 * action's bucket; fails open: a member-scoped read).
 */
export default async function GameLeaderboard({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const principal = await gateCustomerRoute("/game/leaderboard");
  const scope = await requireCustomer(principal);
  if (await isEnabledForRequest("game_paused")) notFound();
  const shops = await loadGameShops(scope);
  const asked = (await searchParams).shop;
  const shop = shops.find((s) => s.shopId === asked) ?? shops[0];
  if (!shop) {
    return (
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 py-8">
        <h1 className="text-h1">Leaderboard</h1>
        <EmptyState
          title="Join a shop to see its leaderboard"
          message="Each shop has its own weekly board for Stack the Gold."
          action={
            <TransitionLink
              href="/game"
              direction="back"
              className={buttonClasses({ variant: "molten" })}
            >
              Play Stack the Gold
            </TransitionLink>
          }
        />
        {/* How the board works, linked here too (COMPLIANCE §5; C-310; P5-B close QA 8). */}
        <p className="text-small text-ink-2">
          <Link
            href={GAME_RULES_PATH}
            prefetch={false}
            className="hit-44 text-ink inline-flex min-h-10 items-center font-semibold underline underline-offset-2"
            data-testid="game-rules-link"
          >
            Game Rules
          </Link>
        </p>
      </div>
    );
  }
  await limitOrThrow({
    key: userKey("action:game.board", scope.userId),
    max: 120,
    windowSec: 60,
    onError: "open",
  });
  const board = await loadGameBoard(scope, shop.shopId);
  return (
    <GameBoardView
      shops={shops}
      shopId={shop.shopId}
      week={board.week}
      optedIn={board.optedIn}
      rows={board.rows}
    />
  );
}
