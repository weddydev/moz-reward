"use client";

import { useEffect, useRef } from "react";
import { GildedEdge } from "@/components/motion/GildedEdge";
import { createRenderer } from "@/lib/game/render";
import {
  BASE,
  type Bar,
  newGame,
  speedAt,
  STACK,
  type StackState,
  slide,
  step,
  topOf,
} from "@/lib/game/stack";
import { haptic } from "@/lib/haptics";
import { reducedMotionNow } from "@/lib/motion/anim";
import { burst } from "@/lib/motion/fx";
import { holdSoundBuild, play } from "@/lib/sound";
import type { GameResult } from "./types";

/** Test hook (test and local environments only, `testHook`): read the state, steer the bar, count frames. */
export type GameTestHook = {
  state: () => StackState;
  running: () => boolean;
  frames: () => number;
  /**
   * Holds the sliding bar at the top bar's x (a perfect drop) or at its zero-overlap edge (game over) until the
   * next real tap or key press drops it.
   */
  aim: (to: "perfect" | "miss") => void;
};
declare global {
  interface Window {
    __mozGame?: GameTestHook;
  }
}

/**
 * Test hook only: the bar held where `aim` asked, past the spawn guard. It sets the bar's time since spawn to when
 * the closed-form slide puts it there (the top bar's centre is `w` from either spawn end, the far end `2w`; whole
 * round trips of `4w` are added to clear the guard), so the recorded drop replays on the server (P4-07).
 */
function aimed(s: StackState, to: "perfect" | "miss"): StackState {
  const top = topOf(s);
  const speed = speedAt(s.score);
  let units = to === "perfect" ? top.w : 2 * top.w;
  while ((units * 1000) / speed < STACK.spawnGuardMs) units += 4 * top.w;
  const sinceSpawn = (units * 1000) / speed;
  const [x, dir] = slide(s.moving, top, s.score, sinceSpawn);
  return { ...s, moving: { ...s.moving, x, dir }, sinceSpawn };
}

/** Keys that drop the bar. */
const DROP_KEYS = new Set([" ", "Enter"]);

/**
 * The game itself (P4-06), its own lazy chunk: a canvas filled by `render.ts` from the pure `step` (stack.ts).
 * - Input: `pointerdown` anywhere on the surface (no click delay; the whole canvas is the target), and Space or
 *   Enter. Input only sets a flag the next frame reads, so two taps in one frame are one drop.
 * - One rAF loop, stopped while the tab is hidden and restarted from the same state with a fresh clock (no jump);
 *   stopped for good when the game is over. A resize, rotation or DPR change re-sizes the canvas only.
 * - Nothing React-rendered per frame: the score is written to its node on a drop.
 * - Sounds and haptics through the shared modules (they follow the customer's setting and never play before a
 *   gesture). The sound's first AudioContext build is held for the whole game: the page's Play tap builds it, so
 *   an idle build can't land mid-game.
 */
export default function StackGame({
  seed,
  onOver,
  testHook = false,
}: {
  seed: number;
  onOver: (result: GameResult) => void;
  testHook?: boolean;
}): React.JSX.Element {
  const surface = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scoreRef = useRef<HTMLSpanElement>(null);
  const overRef = useRef(onOver);
  useEffect(() => {
    overRef.current = onOver;
  }, [onOver]);

  useEffect(() => {
    const el = surface.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const renderer = createRenderer(canvas);
    let state = newGame(seed);
    let pending = false;
    let raf = 0;
    let last = -1;
    let frames = 0;
    let finished = false;
    const dropTimes: number[] = [];
    let aimTo: "perfect" | "miss" | null = null;
    const releaseSound = holdSoundBuild();

    const fit = (): void => {
      // The canvas's own box: the card's 1 px hairline border sits around it (P4-B close D1).
      const box = canvas.getBoundingClientRect();
      renderer.resize({ cssW: box.width, cssH: box.height, dpr: window.devicePixelRatio || 1 });
      renderer.draw(state, reducedMotionNow());
    };

    const feedback = (before: StackState): void => {
      if (state.score > before.score && scoreRef.current)
        scoreRef.current.textContent = state.score.toLocaleString("en-GB");
      const d = state.lastDrop;
      if (state.phase === "over") return;
      if (d?.perfect) {
        play("credit");
        haptic("credit");
        const at = renderer.topCentre(state);
        const box = canvas.getBoundingClientRect();
        burst(box.left + at.x, box.top + at.y, {
          type: "spark",
          count: 8,
          speed: [40, 110],
          angle: -Math.PI / 2,
          spread: 1.2,
          life: [0.4, 0.7],
        });
      } else {
        play("tick");
        haptic("press");
      }
    };

    const frame = (now: number): void => {
      raf = 0;
      frames += 1;
      const dt = last < 0 ? 0 : now - last;
      last = now;
      const reduced = reducedMotionNow();
      if (aimTo) state = aimed(state, aimTo);
      const before = state;
      state = step(state, { drop: pending }, dt, { reduced });
      pending = false;
      if (state.drops !== before.drops) {
        aimTo = null;
        if (state.lastDrop) dropTimes.push(state.lastDrop.sinceSpawn);
        feedback(before);
      }
      renderer.draw(state, reduced);
      if (state.phase === "over" && state.slices.length === 0) {
        finished = true;
        releaseSound();
        overRef.current({
          score: state.score,
          perfects: state.perfects,
          durationMs: Math.round(state.t),
          drops: state.drops,
          seed: state.seed,
          dropTimes: [...dropTimes],
        });
        return;
      }
      raf = requestAnimationFrame(frame);
    };
    const start = (): void => {
      if (raf || finished || document.hidden) return;
      last = -1; // the first frame after a pause moves nothing
      raf = requestAnimationFrame(frame);
    };
    const stop = (): void => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    const onPointer = (e: PointerEvent): void => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pending = true;
    };
    const onKey = (e: KeyboardEvent): void => {
      if (!DROP_KEYS.has(e.key) || e.repeat || finished) return;
      const target = e.target;
      // A focused control keeps its own Enter/Space (a link in the header, the dock).
      if (
        target instanceof Element &&
        target !== el &&
        target.closest("a, button, input, select, textarea")
      )
        return;
      e.preventDefault(); // Space would scroll
      pending = true;
    };
    const onVisibility = (): void => {
      if (document.hidden) stop();
      else start();
    };

    let dprQuery: MediaQueryList | null = null;
    const watchDpr = (): void => {
      dprQuery?.removeEventListener("change", onDpr);
      dprQuery = window.matchMedia(`(resolution: ${String(window.devicePixelRatio || 1)}dppx)`);
      dprQuery.addEventListener("change", onDpr);
    };
    function onDpr(): void {
      fit();
      watchDpr(); // the window moved to a screen with another DPR: watch the new one
    }

    const resize = new ResizeObserver(fit);
    resize.observe(el);
    watchDpr();
    fit();
    el.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisibility);
    el.focus({ preventScroll: true });
    if (testHook)
      window.__mozGame = {
        state: () => state,
        running: () => raf !== 0,
        frames: () => frames,
        aim: (to) => {
          aimTo = to;
        },
      };
    start();

    return () => {
      stop();
      releaseSound();
      resize.disconnect();
      dprQuery?.removeEventListener("change", onDpr);
      el.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVisibility);
      if (testHook) delete window.__mozGame;
    };
  }, [seed, testHook]);

  return (
    <GameFrame>
      <div
        ref={surface}
        tabIndex={-1}
        className="m-game-surface"
        data-testid="game-surface"
        aria-label="Stack the Gold. Tap, or press Space or Enter, to drop the bar."
        role="application"
      >
        <canvas
          ref={canvasRef}
          className="m-game-canvas"
          data-testid="game-canvas"
          aria-hidden="true"
        />
        <p className="m-game-score" aria-hidden="true">
          <span ref={scoreRef} data-testid="game-score">
            0
          </span>
        </p>
      </div>
    </GameFrame>
  );
}

/**
 * The game's placed card (DESIGN §6.1–§6.2, P4-B close D1): the frame doesn't clip, so the gilded edge's gem sits
 * on its corner; the surface inside it carries the placed fill, hairline, bevel and lift, and clips the canvas.
 */
export function GameFrame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="m-game-frame">
      {children}
      <GildedEdge />
    </div>
  );
}

/**
 * A still stack of `height` bars (each a little narrower, set off left and right), the top bar's game unplayed.
 * The start screen asks for enough bars to reach the card's foot (the top bar sits at 58% of its height). `over`:
 * the finished game's stack, without a bar still sliding above it.
 */
export function stillState(height: number, over = false): StackState {
  const s = newGame(1);
  const bars: Bar[] = [BASE];
  for (let i = 1; i < height; i += 1) {
    const prev = bars[i - 1] ?? BASE;
    const w = Math.max(STACK.minOverlap * 4, prev.w - 3 - (i % 3) * 2);
    const x = prev.x + (i % 2 === 0 ? 0 : prev.w - w);
    bars.push({ x, w });
  }
  const top = bars[bars.length - 1] ?? BASE;
  return {
    ...s,
    phase: over ? "over" : s.phase,
    bars,
    score: height - 1,
    moving: { ...s.moving, x: top.x + top.w * 0.55, w: top.w },
    camera: Math.max(0, bars.length - 1 - STACK.cameraLag),
  };
}

/**
 * The start and game-over screens' picture from `md` up (P4-B close D2): the game's own card with a still stack,
 * drawn once (and again on a resize); decorative. Lives in the engine's chunk, so the start screen's JS doesn't grow.
 */
export function StackStill({
  height,
  over = false,
}: {
  height: number;
  over?: boolean;
}): React.JSX.Element {
  const surface = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = surface.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const renderer = createRenderer(canvas);
    const state = stillState(height, over);
    const fit = (): void => {
      const box = canvas.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return;
      renderer.resize({ cssW: box.width, cssH: box.height, dpr: window.devicePixelRatio || 1 });
      renderer.draw(state, true);
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(el);
    return () => {
      resize.disconnect();
    };
  }, [height, over]);
  return (
    <GameFrame>
      <div ref={surface} className="m-game-surface m-game-still" aria-hidden="true">
        <canvas
          ref={canvasRef}
          className="m-game-canvas"
          data-testid="game-still"
          data-bars={height}
        />
      </div>
    </GameFrame>
  );
}
