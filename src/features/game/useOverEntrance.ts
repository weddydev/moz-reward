"use client";

import { type RefObject, useEffect, useLayoutEffect } from "react";
import { reducedMotionNow } from "@/lib/motion/anim";
import { burst } from "@/lib/motion/fx";
import { countUp } from "@/lib/motion/press";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Game over's entrance (P4-B close D5; DESIGN §7.1 expressive tier, §7.4 count-up). The lines and buttons rise
 * 8 px and fade in 60 ms apart (CSS `.m-game-in`, `--i` = the line's place); the score counts up from 0 over 650 ms,
 * cubic out; "A new best!" gets one spark burst as its line lands.
 */
export const OVER_ENTRANCE = {
  staggerMs: 60,
  countMs: 650,
  /** The burst fires this long after the new-best line starts to rise (about where it lands). */
  burstAfterMs: 220,
  burst: {
    type: "spark",
    count: 18,
    speed: [60, 170],
    angle: -Math.PI / 2,
    spread: 1.5,
    life: [0.45, 0.9],
  },
} as const;

/** The stagger place (`--i`) of a rising line. */
export const riseAt = (i: number): React.CSSProperties =>
  ({ "--i": String(i) }) as React.CSSProperties;

/**
 * Runs once per game over (`game`): focus moves to the result heading (P4-B close Q5; never to a button, so a
 * Space still held from play can't start the next game), the score counts up and a new best bursts. A pointer
 * press or a key anywhere on the panel ends the entrance at once (skip-on-tap) and still reaches its target, so
 * Play again is never blocked. Under reduced motion the CSS starts from the visible state, the count shows the
 * score at once and the particle engine adds nothing.
 */
export function useOverEntrance(
  refs: {
    panel: RefObject<HTMLElement | null>;
    digits: RefObject<HTMLElement | null>;
    heading: RefObject<HTMLElement | null>;
    newBest: RefObject<HTMLElement | null>;
  },
  game: number | null,
  score: number,
): void {
  const { panel, digits, heading, newBest } = refs;
  useIsoLayoutEffect(() => {
    if (game === null) return;
    const root = panel.current;
    const el = digits.current;
    if (!root || !el) return;
    heading.current?.focus({ preventScroll: true });
    let stop = countUp(el, score, OVER_ENTRANCE.countMs, 0);
    let timer = 0;
    const line = newBest.current;
    if (line) {
      const rising = line.closest<HTMLElement>(".m-game-in");
      const place = Number(rising?.style.getPropertyValue("--i")) || 0;
      timer = window.setTimeout(
        () => {
          const r = line.getBoundingClientRect();
          burst(r.left + r.width / 2, r.top + r.height / 2, OVER_ENTRANCE.burst);
        },
        reducedMotionNow() ? 0 : place * OVER_ENTRANCE.staggerMs + OVER_ENTRANCE.burstAfterMs,
      );
    }
    const finish = (): void => {
      stop();
      // A zero-length count writes the score in place (React keeps its text node).
      stop = countUp(el, score, 0, score);
      root.setAttribute("data-entered", "");
      root.removeEventListener("pointerdown", finish);
      root.removeEventListener("keydown", finish);
    };
    root.addEventListener("pointerdown", finish);
    root.addEventListener("keydown", finish);
    return () => {
      stop();
      window.clearTimeout(timer);
      root.removeEventListener("pointerdown", finish);
      root.removeEventListener("keydown", finish);
    };
    // Once per game over: later renders of the same game over (the score's answer arriving) don't restart it.
  }, [game]);
}
