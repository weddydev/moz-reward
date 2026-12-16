"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/button-classes";
import { Card } from "@/components/ui/Card";
import { Chip, ChipGroup } from "@/components/ui/Chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { Switch } from "@/components/ui/Switch";
import { formatIsoDay } from "@/lib/format-date";
import { GAME_RULES_PATH } from "@/lib/legal-paths";
import { setBoardOptInAction } from "./actions";
import type { GameShop } from "./types";
import "./game-board.css";

export type BoardViewRow = { rank: number; display: string; score: number; mine: boolean };

/** How a player shows, said beside the switch (the consent's words; COMPLIANCE §7, PRODUCT §12). */
export const OPT_IN_DESCRIPTION =
  "Other members of the shop see your weekly best with your first name and last initial if you've confirmed you're 18 or over, otherwise as an anonymous name like “Stacker 4821”. Switch off at any time.";

/**
 * A joined shop's weekly Stack the Gold leaderboard (P4-07, PRODUCT §12): top 50 and the player's own row, the
 * shop picker, and "Show me on leaderboards" (opt-in, off by default; switching off takes the player off every board
 * at once). The board has no prizes and says so. The rows come from the `game_board` definer: display names and
 * scores only.
 */
export function GameBoardView({
  shops,
  shopId,
  week,
  optedIn: initialOptIn,
  rows,
}: {
  shops: readonly GameShop[];
  shopId: string;
  week: string;
  optedIn: boolean;
  rows: readonly BoardViewRow[];
}): React.JSX.Element {
  const router = useRouter();
  const [optedIn, setOptedIn] = useState(initialOptIn);
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState("");
  const shop = shops.find((s) => s.shopId === shopId);

  const change = async (on: boolean): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setSaid("");
    setOptedIn(on);
    try {
      const res = await setBoardOptInAction({ optIn: on });
      if (!res.ok) {
        setOptedIn(!on);
        setSaid(res.error.message);
        return;
      }
      setSaid(on ? "You're on the leaderboard." : "You're off the leaderboard.");
      // The board reads the switch live: reload its rows (the player's own row appears or goes).
      router.refresh();
    } catch {
      setOptedIn(!on);
      setSaid("We couldn't save that. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-4 pt-6 pb-8 md:pt-8"
      data-testid="game-board"
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Leaderboard</h1>
        <p className="text-ink-2" data-testid="game-board-week">
          {shop?.name ?? "Your shop"} · week of {formatIsoDay(week)}. A new board starts every
          Monday at midnight, UK time. It&apos;s just for fun: there are no prizes.
        </p>
        {/* How the board works, in full (COMPLIANCE §5; C-310). */}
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

      {shops.length > 1 ? (
        <ChipGroup label="Shop" wrap={false}>
          {shops.map((s) => (
            <Chip
              key={s.shopId}
              selected={s.shopId === shopId}
              onToggle={() => {
                router.replace(`/game/leaderboard?shop=${s.shopId}`, { scroll: false });
              }}
            >
              {s.name}
            </Chip>
          ))}
        </ChipGroup>
      ) : null}

      <Card className="overflow-hidden p-0">
        {rows.length === 0 ? (
          <EmptyState
            title="No scores this week yet"
            message={`Play for ${shop?.name ?? "this shop"} to be first on the board.`}
          />
        ) : (
          <ol
            className="divide-line divide-y"
            aria-label="This week's scores"
            data-testid="board-rows"
          >
            {rows.map((r) => (
              <li
                key={`${String(r.rank)}-${r.display}-${r.mine ? "me" : ""}`}
                className={
                  r.mine
                    ? "bg-champagne/50 flex min-h-14 items-center gap-3 px-4 py-3"
                    : "flex min-h-14 items-center gap-3 px-4 py-3"
                }
                data-testid="board-row"
                data-mine={r.mine ? "" : undefined}
              >
                {r.rank <= 3 ? (
                  <span className="w-10 shrink-0">
                    <span className="m-rank tabular-nums" data-rank={r.rank}>
                      <span className="sr-only">#</span>
                      {r.rank}
                    </span>
                  </span>
                ) : (
                  <span className="text-ink-2 w-10 shrink-0 tabular-nums">#{r.rank}</span>
                )}
                <span className="min-w-0 flex-1 truncate">{r.display}</span>
                {r.mine ? <Badge tone="neutral">You</Badge> : null}
                <span className="font-semibold tabular-nums">
                  {r.score.toLocaleString("en-GB")}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <div className="flex flex-col gap-2">
        {optedIn ? null : (
          <p className="text-small text-ink-2" data-testid="game-board-hidden">
            You&apos;re not on the leaderboard, so you have no rank.
          </p>
        )}
        <Switch
          label="Show me on leaderboards"
          description={OPT_IN_DESCRIPTION}
          checked={optedIn}
          disabled={saving}
          onCheckedChange={(on) => void change(on)}
        />
        <p className="text-small text-ink-2" role="status" data-testid="game-board-said">
          {said}
        </p>
      </div>

      <TransitionLink
        href="/game"
        direction="back"
        className={buttonClasses({ variant: "molten", block: true })}
        data-testid="game-board-play"
      >
        Play Stack the Gold
      </TransitionLink>
    </div>
  );
}
