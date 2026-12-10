import { describe, expect, it } from "vitest";
import { newGame, rangeOf, speedAt, STACK, type StackState, step, type StepOptions } from "./stack";

const FRAME = 1000 / 60;
const idle = { drop: false };
const tap = { drop: true };

/** A game whose moving bar sits at `x` (direction right), past the spawn guard. */
function at(x: number, base: Partial<StackState> = {}): StackState {
  const g = { ...newGame(1), ...base };
  return { ...g, moving: { ...g.moving, x, dir: 1 }, sinceSpawn: STACK.spawnGuardMs };
}

const top = (s: StackState) => s.bars[s.bars.length - 1]!;

function run(s: StackState, ms: number, opts?: StepOptions): StackState {
  let g = s;
  for (let t = 0; t < ms; t += FRAME) g = step(g, idle, FRAME, opts);
  return g;
}

describe("[P4-06] Stack the Gold step function", () => {
  it("[P4-06] a new game: one base bar, a bar sliding at the base speed, score 0", () => {
    const g = newGame(42);
    expect(g.phase).toBe("playing");
    expect(g.bars).toEqual([{ x: STACK.startX, w: STACK.startW }]);
    expect(g.moving.w).toBe(STACK.startW);
    expect(g.score).toBe(0);
    expect(speedAt(0)).toBe(STACK.speed.base);
  });

  it("[P4-06] the bar slides and bounces inside its range (never further than the point of zero overlap)", () => {
    let g = newGame(7);
    const [left, right] = rangeOf(top(g));
    for (let i = 0; i < 600; i += 1) {
      g = step(g, idle, FRAME);
      expect(g.moving.x).toBeGreaterThanOrEqual(left);
      expect(g.moving.x).toBeLessThanOrEqual(right);
    }
  });

  it("[P4-06] a drop keeps the overlap and slices the overhang, which falls", () => {
    const base = top(newGame(1));
    const g = step(at(base.x + 40), tap, FRAME);
    expect(g.score).toBe(1);
    expect(top(g)).toEqual({ x: base.x + 40, w: base.w - 40 });
    expect(g.slices).toHaveLength(1);
    expect(g.slices[0]).toMatchObject({ x: base.x + base.w, w: 40, level: 1 });
    expect(g.lastDrop).toMatchObject({ perfect: false, overlap: base.w - 40 });
    // The next bar has the new width and starts at one end of the new range.
    expect(g.moving.w).toBe(base.w - 40);
    const [left, right] = rangeOf(top(g));
    const fromEnd = Math.min(Math.abs(g.moving.x - left), Math.abs(g.moving.x - right));
    expect(fromEnd).toBeLessThanOrEqual((speedAt(1) * FRAME) / 1000 + 1e-9); // one frame from an end
    const later = run(g, 300);
    expect(later.slices[0]!.y).toBeGreaterThan(0); // falling
  });

  it("[P4-06] an overhang on the left is sliced on the left", () => {
    const base = top(newGame(1));
    const g = step(at(base.x - 25), tap, FRAME);
    expect(top(g)).toEqual({ x: base.x, w: base.w - 25 });
    expect(g.slices[0]).toMatchObject({ x: base.x - 25, w: 25 });
  });

  it("[P4-06] overlap of exactly 0 is game over; 1 continues", () => {
    const base = top(newGame(1));
    const zero = step(at(base.x + base.w), tap, FRAME);
    expect(zero.phase).toBe("over");
    expect(zero.score).toBe(0);
    expect(zero.slices[0]).toMatchObject({ w: base.w }); // the whole bar falls
    const one = step(at(base.x + base.w - 1), tap, FRAME);
    expect(one.phase).toBe("playing");
    expect(one.score).toBe(1);
    expect(top(one).w).toBe(1);
  });

  it("[P4-06] a perfect drop keeps the full width and slices nothing", () => {
    const base = top(newGame(1));
    const g = step(at(base.x + STACK.perfectPx), tap, FRAME);
    expect(top(g)).toEqual(base);
    expect(g.slices).toHaveLength(0);
    expect(g.lastDrop).toMatchObject({ perfect: true, overlap: base.w });
    expect(g.perfects).toBe(1);
    const near = step(at(base.x + STACK.perfectPx + 0.5), tap, FRAME);
    expect(near.lastDrop?.perfect).toBe(false);
  });

  it("[P4-06] two taps within one frame are one drop (input is one flag per step)", () => {
    const base = top(newGame(1));
    const g = step(at(base.x + 10), tap, FRAME);
    expect(g.score).toBe(1);
    // The next bar ignores a tap that lands within the spawn guard (a double tap's second half).
    const again = step(g, tap, FRAME);
    expect(again.score).toBe(1);
    expect(again.phase).toBe("playing");
  });

  it("[P4-06] a long stall is clamped: one huge dt moves the bar no more than the clamp allows", () => {
    const g = at(STACK.startX - STACK.startW / 2);
    const after = step(g, idle, 10_000);
    const moved = Math.abs(after.moving.x - g.moving.x);
    expect(moved).toBeLessThanOrEqual((speedAt(0) * STACK.maxDtMs) / 1000 + 1e-9);
    expect(after.t - g.t).toBe(STACK.maxDtMs);
  });

  it("[P4-06] a tiny bar at top speed with a clamped frame still stays inside its range", () => {
    let g = at(0, { bars: [{ x: 100, w: 0.5 }], score: 200 });
    g = { ...g, moving: { x: 100, w: 0.5, dir: 1 } };
    const [left, right] = rangeOf(top(g));
    for (let i = 0; i < 50; i += 1) {
      g = step(g, idle, 50);
      expect(g.moving.x).toBeGreaterThanOrEqual(left);
      expect(g.moving.x).toBeLessThanOrEqual(right);
    }
  });

  it("[P4-06] the speed rises with the score and is capped at its maximum", () => {
    expect(speedAt(1)).toBeGreaterThan(speedAt(0));
    expect(speedAt(10)).toBeGreaterThan(speedAt(5));
    expect(speedAt(10_000)).toBe(STACK.speed.max);
    expect(speedAt(1_000_000)).toBe(STACK.speed.max);
  });

  it("[P4-06] the same seed and the same inputs give the same game (seed determinism)", () => {
    const play = (seed: number): StackState => {
      let g = newGame(seed);
      for (let i = 0; i < 2_000 && g.phase === "playing"; i += 1)
        g = step(g, i % 47 === 46 ? tap : idle, FRAME);
      return g;
    };
    expect(play(1234)).toEqual(play(1234));
    const sides = new Set<number>();
    for (let seed = 1; seed < 20; seed += 1) sides.add(newGame(seed).moving.dir);
    expect(sides.size).toBe(2); // the seed decides which side each bar comes from
  });

  it("[P4-06] after game over input is ignored and the falling bar finishes", () => {
    const base = top(newGame(1));
    const over = step(at(base.x + base.w), tap, FRAME);
    const later = step(over, tap, FRAME);
    expect(later.score).toBe(0);
    expect(later.phase).toBe("over");
    expect(run(over, STACK.slice.fallMs + 100).slices).toHaveLength(0);
  });

  it("[P4-06] reduced motion: a slice fades in place (short), the speed curve is unchanged", () => {
    const rm = { reduced: true };
    const base = top(newGame(1));
    const g = step(at(base.x + 40), tap, FRAME, rm);
    const mid = run(g, STACK.slice.fadeMs / 2, rm);
    expect(mid.slices[0]!.y).toBe(0); // no fall
    expect(run(g, STACK.slice.fadeMs + FRAME, rm).slices).toHaveLength(0);
    expect(STACK.slice.fadeMs).toBeLessThanOrEqual(200);
    // The bar moves exactly as fast as without reduced motion.
    const a = step(at(100), idle, FRAME, rm);
    const b = step(at(100), idle, FRAME);
    expect(a.moving.x).toBe(b.moving.x);
  });

  it("[P4-06] reduced motion switched on mid-game: a slice already falling ends as a short fade", () => {
    const base = top(newGame(1));
    const g = run(step(at(base.x + 40), tap, FRAME), 400);
    expect(g.slices).toHaveLength(1);
    const rm = step(g, idle, FRAME, { reduced: true });
    expect(rm.slices).toHaveLength(0); // older than the fade: gone at once, nothing jumps back
  });

  it("[P4-06] the camera follows the stack (eased; at once under reduced motion)", () => {
    let g = at(STACK.startX);
    for (let i = 0; i < 12; i += 1) {
      g = step(
        { ...g, moving: { ...g.moving, x: top(g).x }, sinceSpawn: STACK.spawnGuardMs },
        tap,
        FRAME,
      );
    }
    expect(g.score).toBe(12);
    expect(g.camera).toBeLessThan(g.score);
    const settled = run(g, 2_000);
    expect(settled.camera).toBeCloseTo(settled.score - STACK.cameraLag, 1);
    const rm = step(g, idle, FRAME, { reduced: true });
    expect(rm.camera).toBe(rm.score - STACK.cameraLag);
  });

  it("[P4-06] game time and drop count are kept for the score check (P4-07)", () => {
    const g = run(newGame(3), 1_000);
    expect(g.t).toBeGreaterThan(990);
    expect(g.drops).toBe(0);
    const d = step({ ...g, sinceSpawn: STACK.spawnGuardMs }, tap, FRAME);
    expect(d.drops).toBe(1);
  });

  it("[P4-06] step never mutates its input (the renderer may still be drawing it)", () => {
    const g = at(STACK.startX + 10);
    const frozen = structuredClone(g);
    step(g, tap, FRAME);
    expect(g).toEqual(frozen);
  });
});
