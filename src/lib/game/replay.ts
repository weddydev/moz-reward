import { BASE, land, slide, spawn, STACK } from "./stack";

/** What a seed and a list of drop times give (P4-07 score check). */
export type Replay = {
  score: number;
  perfects: number;
  /** Index of the drop that ended the game; -1 when the drops ran out first. */
  overAt: number;
  /** Index of the first drop the engine would never have accepted (before the spawn guard, not finite); else -1. */
  badAt: number;
};

/**
 * Replays a Stack the Gold game from its seed and the `sinceSpawn` (ms) at each drop, as the client recorded them
 * (`StackState.lastDrop.sinceSpawn`). Closed form: each drop is one `slide` and one `land`, the same calls `step`
 * makes with the same numbers, so the result is exact whatever frame rate the game ran at. O(drops), no per-frame
 * loop and no arrays copied, so a hostile 2001-drop body costs microseconds. Stops at the game's end: the caller
 * compares `overAt` with the last index to catch drops sent after it.
 */
export function replayGame(seed: number, drops: readonly number[]): Replay {
  let top = BASE;
  let [moving, rng] = spawn(top, seed | 0);
  let score = 0;
  let perfects = 0;
  for (const [i, d] of drops.entries()) {
    if (!Number.isFinite(d) || d < STACK.spawnGuardMs)
      return { score, perfects, overAt: -1, badAt: i };
    const [x] = slide(moving, top, score, d);
    const landing = land(top, x, moving.w, score);
    if (landing.kind === "over") return { score, perfects, overAt: i, badAt: -1 };
    if (landing.kind === "perfect") perfects += 1;
    else top = landing.kept;
    score += 1;
    [moving, rng] = spawn(top, rng);
  }
  return { score, perfects, overAt: -1, badAt: -1 };
}
