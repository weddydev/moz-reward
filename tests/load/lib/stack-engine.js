// The pure parts of Stack the Gold's engine (src/lib/game/stack.ts: `spawn`, `slide`, `land` and what they call), as
// plain JS for the k6 smoke (P4-10 step F). k6 is run with only tests/load mounted (scripts/load-smoke.ts and the
// scheduled CI job), so it can't import the TypeScript file; scripts/lib/load-game-play.test.ts proves this copy
// answers exactly as the engine does (any drift fails it). Change the engine there, then this copy.

const STACK = {
  startX: 75,
  startW: 150,
  speed: { base: 150, perBar: 7, max: 416 },
  perfect: { ms: 25, minPx: 3 },
  minOverlap: 6,
};

/** The base bar. */
export const BASE = { x: STACK.startX, w: STACK.startW };

/** @param {number} score */
function speedAt(score) {
  return Math.min(STACK.speed.max, STACK.speed.base + STACK.speed.perBar * score);
}

/** @param {{ x: number, w: number }} top @returns {[number, number]} */
function rangeOf(top) {
  return [top.x - top.w, top.x + top.w];
}

/** mulberry32: one 32-bit state, returns [0, 1) and the next state. @param {number} rng @returns {[number, number]} */
function next(rng) {
  const s = (rng + 0x6d2b79f5) | 0;
  let r = Math.imul(s ^ (s >>> 15), 1 | s);
  r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
  return [((r ^ (r >>> 14)) >>> 0) / 4_294_967_296, s];
}

/**
 * The next bar, from the seeded side of the top bar's range; returns it and the next rng state.
 * @param {{ x: number, w: number }} top @param {number} rng
 * @returns {[{ x: number, w: number, dir: 1 | -1, x0: number, dir0: 1 | -1 }, number]}
 */
export function spawn(top, rng) {
  const [roll, state] = next(rng);
  const [left, right] = rangeOf(top);
  return roll < 0.5
    ? [{ x: left, w: top.w, dir: 1, x0: left, dir0: 1 }, state]
    : [{ x: right, w: top.w, dir: -1, x0: right, dir0: -1 }, state];
}

/** @param {number} x @param {number} d @param {1 | -1} dir @param {number} lo @param {number} hi @returns {[number, 1 | -1]} */
function bounce(x, d, dir, lo, hi) {
  const span = hi - lo;
  if (span <= 0) return [lo, dir];
  const period = 2 * span;
  const u = dir === 1 ? x - lo : period - (x - lo);
  const v = (((u + d) % period) + period) % period;
  return v <= span ? [lo + v, 1] : [lo + (period - v), -1];
}

/**
 * Where a bar that spawned at `m.x0` going `m.dir0` is `ms` after it spawned.
 * @param {{ x0: number, dir0: 1 | -1 }} m @param {{ x: number, w: number }} top @param {number} score @param {number} ms
 * @returns {[number, 1 | -1]}
 */
export function slide(m, top, score, ms) {
  const [lo, hi] = rangeOf(top);
  return bounce(m.x0, (speedAt(score) * ms) / 1000, m.dir0, lo, hi);
}

/** @param {number} score @param {number} topW */
function perfectWindow(score, topW) {
  const bySpeed = Math.max(STACK.perfect.minPx, (speedAt(score) * STACK.perfect.ms) / 1000);
  return Math.min(bySpeed, topW - STACK.minOverlap);
}

/**
 * What a bar of width `w` dropped at `x` on `top` does: perfect, cut (the overlap is kept) or game over.
 * @param {{ x: number, w: number }} top @param {number} x @param {number} w @param {number} score
 * @returns {{ kind: "perfect" } | { kind: "over" } | { kind: "cut", kept: { x: number, w: number } }}
 */
export function land(top, x, w, score) {
  if (Math.abs(x - top.x) <= perfectWindow(score, top.w)) return { kind: "perfect" };
  const left = Math.max(x, top.x);
  const overlap = Math.min(x + w, top.x + top.w) - left;
  if (!(overlap >= STACK.minOverlap)) return { kind: "over" };
  return { kind: "cut", kept: { x: left, w: overlap } };
}
