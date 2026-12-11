import { BASE, land, slide, spawn, STACK } from "@/lib/game/stack";

/** A recorded game: what the client sends (seed, the `sinceSpawn` at each drop) and what it scored. */
export type Recorded = {
  seed: number;
  drops: number[];
  score: number;
  perfects: number;
  gameMs: number;
};

export type Aim = "perfect" | "cut" | "over";

/**
 * Builds a game for tests (P4-07 plausibility): for each aim, the first drop time from `minMs` on (in `stepMs`
 * steps) that lands that way, using the engine's own `slide` and `land`; the last aim should be "over". Exact
 * numbers, no frames: `replay.test.ts` proves recorded frame-driven games replay the same way.
 */
export function recordGame(
  seed: number,
  aims: readonly Aim[],
  { minMs = STACK.spawnGuardMs, stepMs = 0.25 }: { minMs?: number; stepMs?: number } = {},
): Recorded {
  let top = BASE;
  let [m, rng] = spawn(top, seed | 0);
  let score = 0;
  let perfects = 0;
  let gameMs = 0;
  const drops: number[] = [];
  for (const aim of aims) {
    let found = -1;
    for (let d = minMs; d <= 600_000; d += stepMs) {
      const [x] = slide(m, top, score, d);
      if (land(top, x, m.w, score).kind === aim) {
        found = d;
        break;
      }
    }
    if (found < 0)
      throw new Error(`no ${aim} drop for seed ${String(seed)} at score ${String(score)}`);
    drops.push(found);
    gameMs += found;
    const landing = land(top, slide(m, top, score, found)[0], m.w, score);
    if (landing.kind === "over") break;
    if (landing.kind === "perfect") perfects += 1;
    else top = landing.kept;
    score += 1;
    [m, rng] = spawn(top, rng);
  }
  return { seed, drops, score, perfects, gameMs };
}
