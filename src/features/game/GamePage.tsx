"use client";

import { ScrollText } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TransitionLink } from "@/components/motion/TransitionLink";
import { Button } from "@/components/ui/Button";
import { buttonClasses } from "@/components/ui/button-classes";
import { Chip, ChipGroup } from "@/components/ui/Chip";
import { Icon } from "@/components/ui/Icon";
import { cx } from "@/lib/cx";
import { bestKey, readBest, recordScore } from "@/lib/game/best";
import {
  dropPending,
  keepPending,
  type PendingSubmit,
  pendingKey,
  readPending,
  startAfterPending,
  tooOldToCount,
  wireBody,
} from "@/lib/game/pending";
import type { StartEligibility } from "@/lib/game/rewards";
import { type GameShareResult, shareScore } from "@/lib/game/share";
import { haptic } from "@/lib/haptics";
import { GAME_RULES_PATH } from "@/lib/legal-paths";
import { sayAgain } from "@/lib/say-again";
import { play } from "@/lib/sound";
import { startGameAction, submitGameScoreAction } from "./actions";
import { nextLine, overLines, rankLine, type SendState, startChangedLine, startLine } from "./copy";
import { riseAt, useOverEntrance } from "./useOverEntrance";
import type { GameResult, GameStart, SubmitAnswer } from "./types";
import "./game.css";

/** The engine is its own chunk (PRODUCT §12, ≤ 40 KB gzip), fetched while the start screen shows. */
const loadEngine = () => import("./StackGame");
const StackGame = dynamic(loadEngine, {
  ssr: false,
  loading: () => (
    <div className="m-game-frame">
      <div className="m-game-surface" data-testid="game-loading" />
    </div>
  ),
});
/** The md-up screens' still stack: in the engine's chunk, drawn only from md up (P4-B close D2). */
const StackStill = dynamic(() => loadEngine().then((m) => m.StackStill), {
  ssr: false,
  loading: () => (
    <div className="m-game-frame">
      <div className="m-game-surface m-game-still" />
    </div>
  ),
});

/** Bars in the still: enough to reach the foot of its card at its tallest (520 px). */
const STILL_BARS = 18;
/** More bars than any card can show. */
const STILL_MAX = 40;

/** From md up the start and game-over screens are two columns (game.css). */
const WIDE = "(min-width: 768px)";
const subscribeWide = (changed: () => void): (() => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", changed);
  return () => {
    query.removeEventListener("change", changed);
  };
};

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

/** A game the server issued (P4-07): its id, seed and, for a rewarded play, the snapshot it keeps. */
type Session = {
  sessionId: string;
  seed: number;
  /** This device's clock just before the start was asked for (the kept score's age limit counts from it). */
  startedAt: number;
  shopId: string | null;
  offer: { threshold: number; bonusGold: number } | null;
};

type Phase =
  | { kind: "start" }
  | { kind: "play"; seed: number; game: number; session: Session | null }
  | {
      kind: "over";
      game: number;
      result: GameResult;
      best: number;
      isNew: boolean;
      session: Session | null;
      send: SendState;
    };

/** A local practice game's seed (never sent: the server issues every recorded seed). */
const localSeed = (): number => (Math.random() * 2 ** 31) | 0;

/** Answers that mean "try again later": the kept score stays on the device. */
const RETRY = new Set(["RATE_LIMITED", "UNAVAILABLE", "INTERNAL"]);

/** What sending a score gave: the server's answer, or the score stays kept ("retry"; "signin": signed out). */
type Sent = SubmitAnswer | "retry" | "signin";

/**
 * Sends a score: the server's answer, "retry" when it never arrived or asked to wait, "signin" when the sign-in
 * ended meanwhile (the score is kept and sent once signed in again; P4-B close Q4).
 */
async function sendScore(body: PendingSubmit): Promise<Sent> {
  try {
    const res = await submitGameScoreAction(wireBody(body));
    if (res.ok) return res.data;
    if (res.error.code === "UNAUTHENTICATED") return "signin";
    return RETRY.has(res.error.code) ? "retry" : { status: "unverified" };
  } catch {
    return "retry";
  }
}

/** The game-over state a send leaves. */
const sendStateOf = (sent: Sent): SendState =>
  sent === "retry"
    ? { kind: "kept" }
    : sent === "signin"
      ? { kind: "signin" }
      : { kind: "answer", answer: sent };

/**
 * Stack the Gold (P4-06; PRODUCT §12, DESIGN §13): the start screen (best score, which shop to play for, what a play
 * there earns and the weekly rank, Play, the leaderboard and "Skip for now"), the game, then game over (score, best,
 * the reward line, Play again, Share, back to the Wallet). Free to play and needed for nothing (COMPLIANCE §5).
 * Every button sits in the lower half, ≥ 44 px; the whole game area is the tap target.
 *
 * P4-07: Play asks the server for a session (practice too, so the best follows the account), sending first any
 * score kept from a game that couldn't be sent (a new start supersedes it). A start that fails still plays: a local
 * practice game that isn't sent ("Offline practice"). A finished game's score is kept on the device until the
 * server answers it, and sent again on the next online moment.
 */
export function GamePage({
  userId,
  start: initial,
  testHook,
  initialShopId = null,
}: {
  userId: string;
  start: GameStart;
  testHook: boolean;
  /** fix-qa-1212 Visitor 2: `/game?shop=` from a shop's page preselects that shop when the picker lists it. */
  initialShopId?: string | null;
}): React.JSX.Element {
  const shops = initial.shops;
  const [phase, setPhase] = useState<Phase>({ kind: "start" });
  const [shopId, setShopId] = useState<string>(() =>
    initialShopId && shops.some((s) => s.shopId === initialShopId) ? initialShopId : PRACTICE,
  );
  const [said, setSaid] = useState("");
  const [shareSaid, setShareSaid] = useState("");
  const [starting, setStarting] = useState(false);
  // What the server said since the page loaded: newer than the start screen's facts.
  const [playsLeft, setPlaysLeft] = useState(initial.playsLeftToday);
  const [serverBest, setServerBest] = useState(initial.best);
  const [statusOf, setStatusOf] = useState<Record<string, StartEligibility>>({});
  const [rankOf, setRankOf] = useState<Record<string, number | null>>({});
  const games = useRef(0);
  // A tap while a start (and the kept score's send before it) is still running does nothing (P4-B close C5).
  const inFlight = useRef(false);
  // One send per session at a time: a second ask for the same body waits for the first (P4-B close C9).
  const sending = useRef(new Map<string, Promise<Sent>>());
  const key = bestKey(userId);
  const keptKey = pendingKey(userId);
  const shop = shops.find((s) => s.shopId === shopId) ?? null;
  const shopStatus = (id: string, base: StartEligibility): StartEligibility => {
    const status = statusOf[id] ?? base;
    return status === "eligible" && playsLeft <= 0 ? "used_up" : status;
  };
  const shopRank = (id: string, base: number | null): number | null =>
    id in rankOf ? (rankOf[id] ?? null) : base;

  // The best on this device (0 on the server and until hydrated; another tab's new best shows here too).
  const deviceBest = useSyncExternalStore(
    subscribeStorage,
    () => readBest(storage(), key),
    () => 0,
  );
  const best = Math.max(deviceBest, serverBest);
  // Two columns from md up (false on the server and until hydrated: the still is decorative).
  const wide = useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
  const overPanel = useRef<HTMLDivElement>(null);
  const overDigits = useRef<HTMLSpanElement>(null);
  const overHeading = useRef<HTMLHeadingElement>(null);
  const overNewBest = useRef<HTMLSpanElement>(null);
  useOverEntrance(
    { panel: overPanel, digits: overDigits, heading: overHeading, newBest: overNewBest },
    phase.kind === "over" ? phase.game : null,
    phase.kind === "over" ? phase.result.score : 0,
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

  /** Applies a scored answer to what the start screen says next (best, rank, today's bonus). */
  const learn = useCallback((session: Session, answer: SubmitAnswer): void => {
    if (answer.status !== "scored") return;
    setServerBest((b) => Math.max(b, answer.best));
    const id = session.shopId;
    if (!id) return;
    if (answer.weeklyRank !== null) setRankOf((r) => ({ ...r, [id]: answer.weeklyRank }));
    if (answer.reward === "coming" || answer.reward === "already_today")
      setStatusOf((s) => ({ ...s, [id]: "earned_today" }));
  }, []);

  /** Sends a score, or joins the send of the same session already on its way. */
  const submit = useCallback((body: PendingSubmit): Promise<Sent> => {
    const open = sending.current.get(body.sessionId);
    if (open) return open;
    const sent = sendScore(body).finally(() => {
      sending.current.delete(body.sessionId);
    });
    sending.current.set(body.sessionId, sent);
    return sent;
  }, []);

  /** Shows `send` on the game over of session `sessionId`, if that is still the one showing. */
  const showSend = useCallback((sessionId: string, send: SendState): void => {
    setPhase((p) => (p.kind === "over" && p.session?.sessionId === sessionId ? { ...p, send } : p));
  }, []);

  /** Sends the kept score of an earlier game; true once the server answered it (any answer). */
  const sendKept = useCallback(
    async (body: PendingSubmit): Promise<boolean> => {
      const answer = await submit(body);
      if (answer === "retry") return false;
      showSend(body.sessionId, sendStateOf(answer));
      if (answer === "signin") return false;
      if (answer.status === "scored") setServerBest((b) => Math.max(b, answer.best));
      return true;
    },
    [showSend, submit],
  );

  // A kept score is sent once on the next online moment (and always before the next start).
  useEffect(() => {
    const online = (): void => {
      const kept = readPending(storage(), keptKey);
      if (!kept) return;
      if (tooOldToCount(kept, Date.now())) {
        dropPending(storage(), keptKey, kept.sessionId);
        showSend(kept.sessionId, { kind: "expired" });
        return;
      }
      void sendKept(kept).then((answered) => {
        if (answered) dropPending(storage(), keptKey, kept.sessionId);
      });
    };
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("online", online);
    };
  }, [keptKey, sendKept, showSend]);

  const start = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    // Play is the gesture that wakes sound: its first build happens here, before the game runs.
    play("tick");
    haptic("press");
    setStarting(true);
    setSaid("");
    setShareSaid("");
    const forShop = shop;
    // Set just before the start is asked for (read only when it was answered).
    let startedAt = 0;
    const started = await startAfterPending({
      storage: storage(),
      key: keptKey,
      now: Date.now,
      send: sendKept,
      start: async () => {
        startedAt = Date.now();
        try {
          const res = await startGameAction({ shopId: forShop?.shopId ?? null });
          return res.ok ? res.data : null;
        } catch {
          return null;
        }
      },
    }).finally(() => {
      inFlight.current = false;
      setStarting(false);
    });
    games.current += 1;
    if (!started) {
      // Offline, busy or refused: a local practice game, not sent.
      setPhase({
        kind: "play",
        seed: localSeed(),
        game: games.current,
        session: null,
      });
      return;
    }
    if (forShop) {
      const reason = started.reason;
      // What the screen showed before the press: a refused reward is said, never started silently (C7).
      const changed = startChangedLine(forShop, shopStatus(forShop.shopId, forShop.status), reason);
      if (changed) setSaid(changed);
      if (reason !== "practice") setStatusOf((s) => ({ ...s, [forShop.shopId]: reason }));
    }
    setPlaysLeft(started.playsLeftToday);
    setPhase({
      kind: "play",
      seed: started.seed,
      game: games.current,
      session: {
        sessionId: started.sessionId,
        seed: started.seed,
        startedAt,
        shopId: forShop?.shopId ?? null,
        offer:
          started.eligible && started.threshold !== null && started.bonusGold !== null
            ? { threshold: started.threshold, bonusGold: started.bonusGold }
            : null,
      },
    });
  };

  const over = useCallback(
    (result: GameResult, game: number, session: Session | null) => {
      const kept = recordScore(storage(), key, result.score);
      const isNew = kept.isNew && result.score > serverBest;
      // Past the server's age limit the score can't count: say so, don't send it (P4-B close C1).
      const expired = session !== null && tooOldToCount(session, Date.now());
      setPhase({
        kind: "over",
        game,
        result,
        best: Math.max(kept.best, serverBest),
        isNew,
        session,
        send: !session ? { kind: "offline" } : expired ? { kind: "expired" } : { kind: "sending" },
      });
      setSaid(
        `Game over. You stacked ${result.score.toLocaleString("en-GB")} ${result.score === 1 ? "bar" : "bars"}.${isNew ? " A new best." : ""}`,
      );
      if (!session || expired) return;
      const body: PendingSubmit = {
        sessionId: session.sessionId,
        seed: session.seed,
        score: result.score,
        drops: result.dropTimes,
        startedAt: session.startedAt,
      };
      // Kept first: a send that never arrives is sent again later (once online, and before the next start).
      keepPending(storage(), keptKey, body);
      void submit(body).then((answer) => {
        const answered = answer !== "retry" && answer !== "signin";
        if (answered) {
          // Only this game's body: a later game's kept score stays (P4-B close C2).
          dropPending(storage(), keptKey, body.sessionId);
          learn(session, answer);
        }
        setPhase((p) =>
          p.kind === "over" && p.game === game
            ? {
                ...p,
                send: sendStateOf(answer),
                best:
                  answered && answer.status === "scored" ? Math.max(p.best, answer.best) : p.best,
              }
            : p,
        );
      });
    },
    [key, keptKey, learn, serverBest, submit],
  );

  const share = async (score: number): Promise<void> => {
    const outcome = SHARE_SAID[await shareScore(score, window.location.origin, navigator)];
    setShareSaid(sayAgain(outcome, shareSaid));
  };

  const startText = startLine(
    shop && { ...shop, status: shopStatus(shop.shopId, shop.status) },
    playsLeft,
  );
  const startRank = shop
    ? rankLine(shop.name, initial.optedIn, shopRank(shop.shopId, shop.weeklyRank))
    : null;
  const boardHref = shop ? `/game/leaderboard?shop=${shop.shopId}` : "/game/leaderboard";
  // A game over is for the shop its session was for (an offline game is practice, whatever was picked).
  const overShopId = phase.kind === "over" ? (phase.session?.shopId ?? null) : null;
  const overShop = overShopId ? (shops.find((s) => s.shopId === overShopId) ?? null) : null;
  // Signed out: the next game can't start until signed in again, so nothing is said about it (P4-B close Q4).
  const nextText =
    overShop &&
    phase.kind === "over" &&
    phase.send.kind !== "sending" &&
    phase.send.kind !== "signin"
      ? nextLine({ ...overShop, status: shopStatus(overShop.shopId, overShop.status) }, playsLeft)
      : null;
  const overText =
    phase.kind === "over"
      ? overLines(phase.send, {
          shopName: overShop?.name ?? null,
          offer: phase.session?.offer ?? null,
        })
      : null;

  const newBest = phase.kind === "over" && phase.isNew && phase.result.score > 0;

  return (
    <div className="m-game" data-testid="game" data-phase={phase.kind}>
      {phase.kind === "play" ? <h1 className="sr-only">Stack the Gold</h1> : null}
      <p className="sr-only" aria-live="polite" data-testid="game-live">
        {said}
      </p>

      {phase.kind === "play" ? (
        <StackGame
          key={phase.game}
          seed={phase.seed}
          onOver={(result) => {
            over(result, phase.game, phase.session);
          }}
          testHook={testHook}
        />
      ) : null}

      {phase.kind === "start" && !wide ? (
        // The rules (C-310; COMPLIANCE §5: free to play, how rewards and the board work) as a quiet header link,
        // like the bell. On phones: top right, level with the title, outside the panel whose controls sit within
        // thumb reach. From md up (no thumb rule) it sits in the title row (P5-B close design review M2).
        <GameRulesLink className="m-game-rules" />
      ) : null}
      {phase.kind === "start" ? (
        <div className="m-game-panel" data-testid="game-start">
          {wide ? (
            <div className="m-game-aside">
              <StackStill height={STILL_BARS} />
            </div>
          ) : null}
          <div className="m-game-side">
            <div className="m-game-intro">
              {wide ? (
                <div className="m-game-title">
                  <h1 className="text-h1">Stack the Gold</h1>
                  <GameRulesLink />
                </div>
              ) : (
                <h1 className="text-h1">Stack the Gold</h1>
              )}
              <p className="text-body text-ink-2">
                Tap to drop each gold bar onto the stack. Only the part that overlaps stays, and the
                bars speed up.
              </p>
              <p className="text-body" data-testid="game-best">
                Your best: <strong className="tabular-nums">{best.toLocaleString("en-GB")}</strong>
              </p>
              {startText ? (
                <p className="text-body text-ink" data-testid="game-reward">
                  {startText}
                </p>
              ) : null}
              {startRank ? (
                <p className="text-body text-ink-2" data-testid="game-rank">
                  {startRank}
                </p>
              ) : null}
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
              <Button
                block
                celebrate={false}
                loading={starting}
                onClick={start}
                className="m-game-play"
                data-testid="game-play"
              >
                {/* One line: a long shop name ends in an ellipsis, the whole name stays the button's name. */}
                {shop ? <span className="m-game-play-name">Play for {shop.name}</span> : "Play"}
              </Button>
              <div className={shops.length > 0 ? "grid grid-cols-2 gap-3" : "contents"}>
                {shops.length > 0 ? (
                  <TransitionLink
                    href={boardHref}
                    direction="forward"
                    className={buttonClasses({ variant: "orbit" })}
                    data-testid="game-board-link"
                  >
                    Leaderboard
                  </TransitionLink>
                ) : null}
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
          </div>
        </div>
      ) : null}

      {phase.kind === "over" ? (
        <div className="m-game-panel" data-testid="game-over" ref={overPanel}>
          {wide ? (
            <div className="m-game-aside m-game-in" style={riseAt(0)}>
              {/* As many bars as were stacked, on the first one (a taller stack runs off the card's foot); their widths
                  are the still's own, not the ones that were cut. */}
              <StackStill height={Math.min(phase.result.score + 1, STILL_MAX)} over />
            </div>
          ) : null}
          <div className="m-game-side">
            <div className="m-game-intro">
              <h1 className="text-h1 m-game-in" style={riseAt(0)}>
                Stack the Gold
              </h1>
              {/* The result heading: focus lands here on game over (P4-B close Q5). */}
              <h2
                ref={overHeading}
                tabIndex={-1}
                className="text-body text-ink-2 m-game-in font-sans font-normal outline-none"
                style={riseAt(1)}
                data-testid="game-over-heading"
              >
                <span className="sr-only">Game over. </span>
                {overShop ? `You played for ${overShop.name}.` : "Practice game."}
              </h2>
              <p className="m-game-final m-game-in" style={riseAt(2)} data-testid="game-final">
                {/* The digits count up (hidden from assistive technology); the sr-only copy holds the score. */}
                <span ref={overDigits} className="tabular-nums" aria-hidden="true">
                  {phase.result.score.toLocaleString("en-GB")}
                </span>
                <span className="text-body text-ink-2" aria-hidden="true">
                  {phase.result.score === 1 ? "bar stacked" : "bars stacked"}
                </span>
                <span className="sr-only">
                  {`${phase.result.score.toLocaleString("en-GB")} ${phase.result.score === 1 ? "bar stacked" : "bars stacked"}`}
                </span>
              </p>
              <p className="text-body m-game-in" style={riseAt(3)} data-testid="game-best">
                {newBest ? (
                  // The burst comes from the words themselves, not the middle of the line.
                  <span ref={overNewBest}>A new best!</span>
                ) : (
                  <>
                    Your best:{" "}
                    <strong className="tabular-nums">{phase.best.toLocaleString("en-GB")}</strong>
                  </>
                )}
              </p>
              {/* The reward outcome is announced when it arrives (the score is sent after game over). */}
              <p
                className="text-body text-ink m-game-in font-semibold"
                style={riseAt(4)}
                role="status"
                data-testid="game-reward"
              >
                {overText?.reward ?? ""}
              </p>
              {overText?.rank ? (
                <p
                  className="text-body text-ink-2 m-game-in"
                  style={riseAt(5)}
                  data-testid="game-rank"
                >
                  {overText.rank}
                </p>
              ) : null}
              {/* Play again skips the start screen, so its line for the next game shows here (before play). */}
              {nextText ? (
                <p
                  className="text-small text-ink-2 m-game-in"
                  style={riseAt(6)}
                  data-testid="game-next"
                >
                  {nextText}
                </p>
              ) : null}
            </div>
            <div className="m-game-actions">
              <div className="m-game-in" style={riseAt(7)}>
                <Button
                  block
                  celebrate={false}
                  loading={starting}
                  onClick={start}
                  data-testid="game-again"
                >
                  Play again
                </Button>
              </div>
              {/* With a shop, the leaderboard pairs with Share (the Wallet is one tap away in the dock and the
                  sidebar), so every button fits above the dock on a short phone (P4-B close Q3/D11). */}
              <div className="m-game-in grid grid-cols-2 gap-3" style={riseAt(8)}>
                <Button
                  variant="orbit"
                  celebrate={false}
                  onClick={() => share(phase.result.score)}
                  data-testid="game-share"
                >
                  Share
                </Button>
                {overShop ? (
                  <TransitionLink
                    href={`/game/leaderboard?shop=${overShop.shopId}`}
                    direction="forward"
                    className={buttonClasses({ variant: "orbit" })}
                    data-testid="game-board-link"
                  >
                    Leaderboard
                  </TransitionLink>
                ) : (
                  <TransitionLink
                    href="/wallet"
                    direction="back"
                    className={buttonClasses({ variant: "orbit" })}
                    data-testid="game-back"
                  >
                    Wallet
                  </TransitionLink>
                )}
              </div>
              <p className="text-small text-ink-2" role="status" data-testid="game-share-said">
                {shareSaid}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The Game Rules header link (P5-05, C-310): the bell's pearl surface and 44 px height, with its name on it. */
function GameRulesLink({ className }: { className?: string }): React.JSX.Element {
  return (
    <Link
      href={GAME_RULES_PATH}
      prefetch={false}
      aria-label="Game Rules"
      className={cx(
        className,
        "pressable border-line text-ink text-small inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border bg-white/80 px-3.5 font-semibold max-[359px]:gap-1 max-[359px]:px-2.5",
      )}
      data-testid="game-rules-link"
    >
      <Icon icon={ScrollText} size={18} />
      Rules
    </Link>
  );
}
