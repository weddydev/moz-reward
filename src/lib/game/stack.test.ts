import { describe, expect, it } from "vitest";
import {
  bounce,
  land,
  newGame,
  perfectWindow,
  rangeOf,
  slide,
  speedAt,
  STACK,
  type StackState,
  step,
  type StepOptions,
} from "./stack";

const FRAME = 1000 / 60;
const idle = { drop: false };
const tap = { drop: true };

/**
 * A game whose moving bar sits at `x` (direction right), just past the spawn guard: it spawned the guard's worth of
 * travel to the left of `x`, so the closed-form slide carries on from there.
 */
function at(x: number, base: Partial<StackState> = {}): StackState {
  const g = { ...newGame(1), ...base };
  const x0 = x - (speedAt(g.score) * STACK.spawnGuardMs) / 1000;
  return { ...g, moving: { ...g.moving, x, dir: 1, x0, dir0: 1 }, sinceSpawn: STACK.spawnGuardMs };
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

  it("[P4-06] overlap of exactly 0 is game over; [P4-07] so is one below minOverlap, which continues at minOverlap", () => {
    const base = top(newGame(1));
    const zero = step(at(base.x + base.w), tap, FRAME);
    expect(zero.phase).toBe("over");
    expect(zero.score).toBe(0);
    expect(zero.slices[0]).toMatchObject({ w: base.w }); // the whole bar falls
    const under = step(at(base.x + base.w - (STACK.minOverlap - 0.001)), tap, FRAME);
    expect(under.phase).toBe("over");
    expect(under.score).toBe(0);
    const min = step(at(base.x + base.w - STACK.minOverlap), tap, FRAME);
    expect(min.phase).toBe("playing");
    expect(min.score).toBe(1);
    expect(top(min).w).toBe(STACK.minOverlap);
  });

  it("[P4-06] a perfect drop keeps the full width and slices nothing", () => {
    const base = top(newGame(1));
    const window = perfectWindow(0, base.w);
    const g = step(at(base.x + window), tap, FRAME);
    expect(top(g)).toEqual(base);
    expect(g.slices).toHaveLength(0);
    expect(g.lastDrop).toMatchObject({ perfect: true, overlap: base.w });
    expect(g.perfects).toBe(1);
    const near = step(at(base.x + window + 0.01), tap, FRAME);
    expect(near.lastDrop?.perfect).toBe(false);
  });

  it("[P4-07] the perfect window is time-based: 25 ms of the bar's travel at every speed, never under 3 units (P4-B close)", () => {
    // 150 units/s at score 0: 3.75 units; 416 units/s from score 38: 10.4 units.
    expect(perfectWindow(0, 150)).toBeCloseTo(3.75, 9);
    expect(perfectWindow(38, 150)).toBeCloseTo(10.4, 9);
    expect(perfectWindow(500, 150)).toBeCloseTo(10.4, 9);
    for (const score of [0, 10, 25, 38, 200]) {
      const ms = (perfectWindow(score, 150) / speedAt(score)) * 1000;
      expect(ms).toBeCloseTo(STACK.perfect.ms, 9);
      expect(perfectWindow(score, 150)).toBeGreaterThanOrEqual(STACK.perfect.minPx);
    }
    // The same offset is a cut at score 0 and perfect at top speed: the window grew with the speed.
    const base = { x: 75, w: 150 };
    expect(land(base, 75 + 8, 150, 0).kind).toBe("cut");
    expect(land(base, 75 + 8, 150, 38).kind).toBe("perfect");
    expect(land(base, 75 - 10.39, 150, 38).kind).toBe("perfect");
    expect(land(base, 75 - 10.41, 150, 38).kind).toBe("cut");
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
    g = { ...g, moving: { x: 100, w: 0.5, dir: 1, x0: 100, dir0: 1 } };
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
    expect(STACK.slice.fadeMs).toBe(150); // DESIGN §7.2: a reduced-motion fade is at most 150 ms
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
  it("[P4-07] a narrow bar is perfect-or-over: the perfect window shrinks to w − minOverlap", () => {
    expect(STACK.minOverlap).toBe(6); // ≈ 4 px at 320 (P4-B close; was 3, a 1.9 px sliver)
    const narrow = { x: 100, w: 8 };
    const window = narrow.w - STACK.minOverlap; // 2 (under the 3.75 the speed gives)
    expect(perfectWindow(0, narrow.w)).toBe(window);
    expect(land(narrow, narrow.x + window, narrow.w, 0).kind).toBe("perfect");
    expect(land(narrow, narrow.x - window, narrow.w, 0).kind).toBe("perfect");
    expect(land(narrow, narrow.x + window + 0.001, narrow.w, 0).kind).toBe("over"); // overlap < minOverlap
    // At minOverlap wide only the exact centre is perfect; anything else ends the game.
    const thin = { x: 100, w: STACK.minOverlap };
    expect(land(thin, 100, thin.w, 0).kind).toBe("perfect");
    expect(land(thin, 100.001, thin.w, 0).kind).toBe("over");
    // A wide bar keeps the speed's window.
    expect(land({ x: 75, w: 150 }, 75 + perfectWindow(0, 150), 150, 0).kind).toBe("perfect");
  });

  it("[P4-07] random tapping always ends the game (P4-06's could not end: a float never lands on an end)", () => {
    let ended = 0;
    for (let seed = 1; seed <= 40; seed += 1) {
      let g = newGame(seed);
      let r = seed * 7_919;
      for (let i = 0; i < 60_000 && g.phase === "playing"; i += 1) {
        r = (Math.imul(r, 1_103_515_245) + 12_345) & 0x7fffffff;
        g = step(g, { drop: r % 37 === 0 }, FRAME);
      }
      if (g.phase === "over") ended += 1;
      expect(top(g).w).toBeGreaterThanOrEqual(STACK.minOverlap);
    }
    expect(ended).toBe(40);
  });

  it("[P4-07] the bar's position is a closed form of its spawn and sinceSpawn (equals the old per-frame stepper)", () => {
    let r = 12_345;
    const rand = (): number => {
      r = (Math.imul(r, 1_103_515_245) + 12_345) & 0x7fffffff;
      return r / 0x7fffffff;
    };
    for (let trial = 0; trial < 50; trial += 1) {
      const top0 = { x: 40 + rand() * 200, w: 1 + rand() * 149 };
      const score = Math.floor(rand() * 60);
      const [lo, hi] = rangeOf(top0);
      const dir0: 1 | -1 = rand() < 0.5 ? 1 : -1;
      const x0 = dir0 === 1 ? lo : hi;
      // The P4-06 stepper: add each clamped frame's move to the last position.
      let x = x0;
      let dir = dir0;
      let since = 0;
      for (let f = 0; f < 600; f += 1) {
        const dt = Math.min(rand() * 40, STACK.maxDtMs);
        [x, dir] = bounce(x, (speedAt(score) * dt) / 1000, dir, lo, hi);
        since += dt;
        const [cx] = slide({ x0, dir0 }, top0, score, since);
        expect(Math.abs(cx - x)).toBeLessThan(1e-9);
      }
    }
  });

  it("[P4-07] step keeps x equal to slide(sinceSpawn), and a drop records that sinceSpawn", () => {
    let g = newGame(9);
    for (let i = 0; i < 400 && g.phase === "playing"; i += 1) {
      const before = g;
      g = step(g, { drop: i % 23 === 22 }, 7 + (i % 11) * 3);
      if (g.drops !== before.drops) expect(g.lastDrop?.sinceSpawn).toBe(before.sinceSpawn);
      if (g.phase === "playing")
        expect(g.moving.x).toBe(slide(g.moving, top(g), g.score, g.sinceSpawn)[0]);
    }
    expect(g.drops).toBeGreaterThan(5);
  });
});
