// A Stack the Gold game for the k6 smoke's score submit (P4-10 step F, criterion 3): played from the session's own
// server seed with the engine's `slide` and `land` (the same pure functions the browser ships and the server replays),
// so the submit goes through `validatePlay` and is scored like a person's game. k6 (tests/load/smoke.js) imports
// this file; the engine is lib/stack-engine.js, a plain-JS copy of the pure functions that the unit test
// scripts/lib/load-game-play.test.ts keeps equal to src/lib/game/stack.ts (and every play passes validatePlay, never
// the fraud pattern).
//
// Human-like on purpose (as the demo seed's autoplayer, DECISIONS 13 Dec "P4-10 step D1"): no drop sooner than
// MIN_DROP_MS after its bar spawns, every bar a near-miss cut (no perfect drops at all, so `perfects / drops` is 0,
// far from fraud rule 8), then one miss that ends the game.
import { BASE, land, slide, spawn } from "./stack-engine.js";

/** No drop sooner than this after its bar spawns (the engine's guard is 100 ms; the per-bar floor 150 ms). */
export const MIN_DROP_MS = 350;
/** The longest one bar is searched (one full sweep at the slowest speed is about 2 s). */
const SEARCH_MS = 4_000;
/** A near-miss keeps at least this share of the bar (else the widest cut found). */
const CUT_KEEP = 0.9;

/**
 * The drop time (whole ms after spawn) for `aim` on this bar, or -1 when the bar has none.
 * @param {{ x0: number, dir0: 1 | -1, w: number }} m @param {{ x: number, w: number }} top
 * @param {number} score @param {"cut" | "over"} aim
 * @returns {number}
 */
function dropFor(m, top, score, aim) {
  let best = -1;
  let bestKept = 0;
  for (let d = MIN_DROP_MS; d <= MIN_DROP_MS + SEARCH_MS; d += 1) {
    const [x] = slide(m, top, score, d);
    const landing = land(top, x, m.w, score);
    if (aim === "over") {
      if (landing.kind === "over") return d;
    } else if (landing.kind === "cut") {
      if (landing.kept.w >= top.w * CUT_KEEP) return d;
      if (landing.kept.w > bestKept) {
        bestKept = landing.kept.w;
        best = d;
      }
    }
  }
  return best;
}

/**
 * A finished game scoring exactly `target` bars (all cuts), then a miss. Throws only if the engine leaves no way to
 * reach the target (never for the smoke's small targets: see the unit test).
 * @param {number} seed the session's seed (from `startGameAction`) @param {number} target bars to place (1–10)
 * @returns {{ seed: number, score: number, drops: number[], perfects: number, gameMs: number }}
 */
export function loadPlay(seed, target) {
  if (!Number.isInteger(target) || target < 1 || target > 10)
    throw new RangeError("target must be a whole number 1-10");
  let top = BASE;
  let [m, rng] = spawn(top, seed | 0);
  let score = 0;
  let gameMs = 0;
  const drops = [];
  for (;;) {
    const aim = score >= target ? "over" : "cut";
    const d = dropFor(m, top, score, aim);
    if (d < 0) throw new Error(`load play: no ${aim} drop at bar ${String(score)}`);
    drops.push(d);
    gameMs += d;
    const landing = land(top, slide(m, top, score, d)[0], m.w, score);
    if (landing.kind === "over") break;
    if (landing.kind !== "cut")
      throw new Error(`load play: a ${landing.kind} drop at bar ${String(score)}`);
    top = landing.kept;
    score += 1;
    [m, rng] = spawn(top, rng);
  }
  return { seed, score, drops, perfects: 0, gameMs };
}
