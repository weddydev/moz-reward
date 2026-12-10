"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Chip, ChipGroup } from "@/components/ui/Chip";
import { bestKey, readBest, recordScore } from "@/lib/game/best";
import { type GameShareResult, shareScore } from "@/lib/game/share";
import { haptic } from "@/lib/haptics";
import { play } from "@/lib/sound";
import type { GameResult, GameShop } from "./types";
import "./game.css";

/** The engine is its own chunk (PRODUCT §12, ≤ 40 KB gzip), fetched while the start screen shows. */
const loadEngine = () => import("./StackGame");
const StackGame = dynamic(loadEngine, {
  ssr: false,
  loading: () => <div className="m-game-surface" data-testid="game-loading" />,
});

const PRACTICE = "practice";

const SHARE_SAID: Record<GameShareResult, string> = {
  shared: "",
  cancelled: "",
  copied: "Link copied.",
  failed: "Couldn't share. Please try again.",
};

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const subscribeStorage = (changed: () => void): (() => void) => {
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener("storage", changed);
  };
};

type Phase =
  | { kind: "start" }
  | { kind: "play"; seed: number; game: number }
  | { kind: "over"; result: GameResult; best: number; isNew: boolean };

/**
 * Stack the Gold (P4-06; PRODUCT §12, DESIGN §13): the start screen (best score, which shop to play for, Play, and
 * "Skip for now"), the game, then game over (score, best, Play again, Share, back to the Wallet). Free to play and
 * needed for nothing (COMPLIANCE §5). Every button sits in the lower half, ≥ 44 px; the whole game area is the
 * tap target. P4-07 adds the rewarded game (server session) for the picked shop and the weekly rank.
 */
export function GamePage({
  userId,
  shops,
  testHook,
}: {
  userId: string;
  shops: readonly GameShop[];
  testHook: boolean;
}): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>({ kind: "start" });
  const [shopId, setShopId] = useState<string>(PRACTICE);
  const [said, setSaid] = useState("");
  const [shareSaid, setShareSaid] = useState("");
  const games = useRef(0);
  const key = bestKey(userId);
  const shop = shops.find((s) => s.shopId === shopId) ?? null;

  // The best on this device (0 on the server and until hydrated; another tab's new best shows here too).
  const best = useSyncExternalStore(
    subscribeStorage,
    () => readBest(storage(), key),
    () => 0,
  );

  useEffect(() => {
    // Fetch the engine while the customer reads the start screen, so Play starts at once.
    if (typeof window.requestIdleCallback !== "function") {
      void loadEngine();
      return;
    }
    const idle = window.requestIdleCallback(() => void loadEngine());
    return () => {
      window.cancelIdleCallback(idle);
    };
  }, []);

  const start = (): void => {
    // Play is the gesture that wakes sound: its first build happens here, before the game runs.
    play("tick");
    haptic("press");
    games.current += 1;
    setSaid("");
    setShareSaid("");
    setPhase({
      kind: "play",
      seed: (Math.random() * 2 ** 31) | 0,
      game: games.current,
    });
  };

  const over = useCallback(
    (result: GameResult) => {
      const kept = recordScore(storage(), key, result.score);
      setPhase({ kind: "over", result, best: kept.best, isNew: kept.isNew });
      setSaid(
        `Game over. You stacked ${result.score.toLocaleString("en-GB")} ${result.score === 1 ? "bar" : "bars"}.${kept.isNew ? " A new best." : ""}`,
      );
    },
    [key],
  );

  const share = async (score: number): Promise<void> => {
    setShareSaid(SHARE_SAID[await shareScore(score, window.location.origin, navigator)]);
  };

  return (
    <div className="m-game" data-testid="game" data-phase={phase.kind}>
      <h1 className={phase.kind === "play" ? "sr-only" : "text-h1"}>Stack the Gold</h1>
      <p className="sr-only" aria-live="polite" data-testid="game-live">
        {said}
      </p>

      {phase.kind === "play" ? (
        <StackGame key={phase.game} seed={phase.seed} onOver={over} testHook={testHook} />
      ) : null}

      {phase.kind === "start" ? (
        <div className="m-game-panel" data-testid="game-start">
          <div className="m-game-intro">
            <p className="text-body text-ink-2">
              Tap to drop each gold bar onto the stack. Only the part that overlaps stays, and the
              bars speed up.
            </p>
            <p className="text-body" data-testid="game-best">
              Your best: <strong className="tabular-nums">{best.toLocaleString("en-GB")}</strong>
            </p>
          </div>
          <div className="m-game-actions">
            {shops.length > 0 ? (
              <ChipGroup label="Play for" wrap={false}>
                <Chip
                  selected={shopId === PRACTICE}
                  onToggle={() => {
                    setShopId(PRACTICE);
                  }}
                >
                  Practice
                </Chip>
                {shops.map((s) => (
                  <Chip
                    key={s.shopId}
                    selected={shopId === s.shopId}
                    onToggle={() => {
                      setShopId(s.shopId);
                    }}
                  >
                    {s.name}
                  </Chip>
                ))}
              </ChipGroup>
            ) : null}
            <Button block celebrate={false} onClick={start} data-testid="game-play">
              {shop ? `Play for ${shop.name}` : "Play"}
            </Button>
            <TransitionLink
              href="/wallet"
              direction="back"
              className={buttonClasses({ variant: "ghost", block: true })}
              data-testid="game-skip"
            >
              Skip for now
            </TransitionLink>
          </div>
        </div>
      ) : null}

      {phase.kind === "over" ? (
        <div className="m-game-panel" data-testid="game-over">
          <div className="m-game-intro">
            <p className="text-body text-ink-2">
              {shop ? `You played for ${shop.name}.` : "Practice game."}
            </p>
            <p className="m-game-final" data-testid="game-final">
              <span className="tabular-nums">{phase.result.score.toLocaleString("en-GB")}</span>
              <span className="text-body text-ink-2">
                {phase.result.score === 1 ? "bar stacked" : "bars stacked"}
              </span>
            </p>
            <p className="text-body" data-testid="game-best">
              {phase.isNew && phase.result.score > 0 ? (
                "A new best!"
              ) : (
                <>
                  Your best:{" "}
                  <strong className="tabular-nums">{phase.best.toLocaleString("en-GB")}</strong>
                </>
              )}
            </p>
          </div>
          <div className="m-game-actions">
            <Button block celebrate={false} onClick={start} data-testid="game-again">
              Play again
            </Button>
            <div className="grid grid-cols-2 gap-3">
              <Button
                variant="orbit"
                celebrate={false}
                onClick={() => share(phase.result.score)}
                data-testid="game-share"
              >
                Share
              </Button>
              <TransitionLink
                href="/wallet"
                direction="back"
                className={buttonClasses({ variant: "orbit" })}
                data-testid="game-back"
              >
                Wallet
              </TransitionLink>
            </div>
            <p className="text-small text-ink-2" role="status" data-testid="game-share-said">
              {shareSaid}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
