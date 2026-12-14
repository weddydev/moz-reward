import "server-only";
import { BASE, type Bar, land, slide, spawn } from "@/lib/game/stack";

/**
 * P4-10 D1 (security design check: "a server-only autoplayer is acceptable", HIGH 2): a Stack the Gold game for the
 * demo leaderboard, played from a session's own server seed with the engine's `slide` and `land` (the browser ships
 * the same two functions, so this gives nobody anything new). The submit still goes through `validatePlay` and the
 * real wall-time wait. Server-only, and ESLint lets only the market seed and test support import it.
 *
 * Human-like on purpose: every drop waits at least `MIN_DROP_MS` (well inside the per-bar and burst bounds), most bars
 * are near-misses that trim the bar a little, and every third is perfect, so `perfects / drops` stays far below the
 * fraud pattern ratio (rule 8).
 */
export type DemoPlay = {
  seed: number;
  drops: number[];
  score: number;
  perfects: number;
  gameMs: number;
};

/** No drop sooner than this after its bar spawns (the spawn guard is 100 ms; a person rarely beats ~0.3 s). */
export const MIN_DROP_MS = 320;
/** The longest one bar is searched for a landing (one full sweep at the slowest speed is about 2 s). */
const SEARCH_MS = 4_000;
/** A near-miss keeps at least this share of the bar. */
const CUT_KEEP = 0.96;

type Aim = "perfect" | "cut" | "over";

const aimAt = (bar: number, target: number): Aim =>
  bar >= target ? "over" : bar % 3 === 2 ? "perfect" : "cut";

/** The drop time (whole ms after spawn) for `aim` on this bar, or -1 when the bar has none. */
function dropFor(
  m: Parameters<typeof slide>[0] & { w: number },
  top: Bar,
  score: number,
  aim: Aim,
): number {
  let bestCut = -1;
  let bestKept = 0;
  for (let d = MIN_DROP_MS; d <= MIN_DROP_MS + SEARCH_MS; d += 1) {
    const [x] = slide(m, top, score, d);
    const landing = land(top, x, m.w, score);
    if (aim === "cut" && landing.kind === "cut") {
      if (landing.kept.w >= top.w * CUT_KEEP) return d;
      if (landing.kept.w > bestKept) {
        bestKept = landing.kept.w;
        bestCut = d;
      }
    } else if (landing.kind === aim) return d;
  }
  return bestCut;
}

/**
 * A finished game scoring exactly `target` bars, then a miss. A bar too narrow to cut falls back to a perfect drop;
 * throws only if the engine leaves no way to reach the target (never for a target under ~40: see the test).
 */
export function demoPlay(seed: number, target: number): DemoPlay {
  if (!Number.isInteger(target) || target < 1)
    throw new RangeError("target must be a whole number ≥ 1");
  let top: Bar = BASE;
  let [m, rng] = spawn(top, seed | 0);
  let score = 0;
  let perfects = 0;
  let gameMs = 0;
  const drops: number[] = [];
  for (;;) {
    const aim = aimAt(score, target);
    let d = dropFor(m, top, score, aim);
    if (d < 0 && aim === "cut") d = dropFor(m, top, score, "perfect");
    if (d < 0) throw new Error(`demo play: no ${aim} drop at bar ${String(score)}`);
    drops.push(d);
    gameMs += d;
    const landing = land(top, slide(m, top, score, d)[0], m.w, score);
    if (landing.kind === "over") break;
    if (landing.kind === "perfect") perfects += 1;
    else top = landing.kept;
    score += 1;
    [m, rng] = spawn(top, rng);
  }
  return { seed, drops, score, perfects, gameMs };
}
