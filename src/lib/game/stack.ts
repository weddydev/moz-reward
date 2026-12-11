/**
 * Stack the Gold (PRODUCT §12): the whole game as a pure step function, `step(state, input, dt) → state`, so every
 * rule is unit-tested and a seed plus the drop times replays a game exactly (P4-07 checks scores against that).
 * The renderer only draws a state; nothing here touches the DOM, time or randomness outside the seed.
 *
 * Units are logical: the field is `fieldW` wide, a bar `barH` tall; the canvas scales them to the screen. A bar
 * slides between the two points where its overlap with the top bar is exactly zero and bounces there; a drop keeps
 * the overlap, slices the overhang off (it falls) and sends the next, narrower bar from a seeded side, faster.
 * An overlap below `minOverlap` ends the game ("zero" at screen scale: without it a float position never lands
 * exactly on an end and the game could not end; P4-07 DECISIONS).
 *
 * The sliding bar's position is a closed form of where it spawned and the time since (`slide`), never a sum of
 * per-frame moves, so the server can replay a game from the seed and the recorded `sinceSpawn` at each drop
 * (`replay.ts`) bit for bit, whatever the player's frame rate.
 */

export const STACK = {
  /** The field the bars live in (logical units; the base bar sits in the middle half). */
  fieldW: 300,
  barH: 22,
  startX: 75,
  startW: 150,
  /** Units a second: `base + perBar × score`, capped at `max` (reached at score 38). */
  speed: { base: 150, perBar: 7, max: 416 },
  /** One step never covers more than this: a long stall (a slow frame, a debugger) can't jump the bar. */
  maxDtMs: 50,
  /**
   * A drop within `ms` of the bar's travel of the top bar (`speedAt(score) × ms / 1000` units, never under `minPx`)
   * is perfect: it keeps the whole width. By time, so the window is as easy to hit at top speed as at the start
   * (P4-B close: a 3-unit window was ±20 ms at the start and ±7 ms at top speed, under one frame).
   */
  perfect: { ms: 25, minPx: 3 },
  /**
   * An overlap below this ends the game (the whole bar falls): 6 units, ≈ 4 px at 320 (P4-B close; 3 left a 1.9 px
   * sliver). The perfect window shrinks to `w − minOverlap` on a narrow bar, so a bar too narrow to cut is
   * perfect-or-over and the game always ends.
   */
  minOverlap: 6,
  /** A new bar ignores a tap for this long: a double tap's second half doesn't drop it at its starting edge. */
  spawnGuardMs: 100,
  /** A sliced-off piece: falls (units/s²) for `fallMs`; under reduced motion it fades where it was over `fadeMs`. */
  slice: { gravity: 2_400, fallMs: 900, fadeMs: 150 },
  /** The camera keeps this many placed bars below the top in view and eases there (ms time constant). */
  cameraLag: 4,
  cameraTauMs: 140,
} as const;

export type Bar = { readonly x: number; readonly w: number };
export type Slice = {
  readonly x: number;
  readonly w: number;
  /** The level it was cut at (0 = the base bar's level). */
  readonly level: number;
  /** Units fallen so far, and its speed. */
  readonly y: number;
  readonly vy: number;
  readonly age: number;
};
/** The sliding bar: where it is now, and where and which way it spawned (`slide` computes `x`/`dir` from those). */
export type Moving = {
  readonly x: number;
  readonly w: number;
  readonly dir: 1 | -1;
  readonly x0: number;
  readonly dir0: 1 | -1;
};
export type StackState = {
  readonly phase: "playing" | "over";
  readonly seed: number;
  /** mulberry32 state. */
  readonly rng: number;
  /** Placed bars, base first. */
  readonly bars: readonly Bar[];
  readonly moving: Moving;
  /** Game time since the sliding bar spawned (ms, the sum of clamped steps): a drop is recorded as this. */
  readonly sinceSpawn: number;
  readonly score: number;
  readonly perfects: number;
  readonly drops: number;
  readonly slices: readonly Slice[];
  /** Game time (ms, clamped steps). */
  readonly t: number;
  /** Bottom of the view, in levels. */
  readonly camera: number;
  readonly lastDrop: {
    readonly at: number;
    readonly perfect: boolean;
    readonly overlap: number;
    /** The bar's `sinceSpawn` when it was dropped: the number the client sends for the score check (P4-07). */
    readonly sinceSpawn: number;
  } | null;
};
export type StepInput = { readonly drop: boolean };
export type StepOptions = { readonly reduced?: boolean };

export function speedAt(score: number): number {
  return Math.min(STACK.speed.max, STACK.speed.base + STACK.speed.perBar * score);
}

/** Where a bar of the top's width may be: from touching its left edge to touching its right (overlap 0 at both). */
export function rangeOf(top: Bar): [number, number] {
  return [top.x - top.w, top.x + top.w];
}

/** mulberry32: one 32-bit state, returns [0, 1) and the next state. */
function next(rng: number): [number, number] {
  const s = (rng + 0x6d2b79f5) | 0;
  let r = Math.imul(s ^ (s >>> 15), 1 | s);
  r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
  return [((r ^ (r >>> 14)) >>> 0) / 4_294_967_296, s];
}

/** The next bar, from the seeded side of the top bar's range; returns it and the next rng state. */
export function spawn(top: Bar, rng: number): [Moving, number] {
  const [roll, state] = next(rng);
  const [left, right] = rangeOf(top);
  return roll < 0.5
    ? [{ x: left, w: top.w, dir: 1, x0: left, dir0: 1 }, state]
    : [{ x: right, w: top.w, dir: -1, x0: right, dir0: -1 }, state];
}

export const BASE: Bar = { x: STACK.startX, w: STACK.startW };

/** The top placed bar (there is always the base). */
export const topOf = (s: Pick<StackState, "bars">): Bar => s.bars[s.bars.length - 1] ?? BASE;

export function newGame(seed: number): StackState {
  const base = BASE;
  const [moving, rng] = spawn(base, seed | 0);
  return {
    phase: "playing",
    seed,
    rng,
    bars: [base],
    moving,
    sinceSpawn: 0,
    score: 0,
    perfects: 0,
    drops: 0,
    slices: [],
    t: 0,
    camera: 0,
    lastDrop: null,
  };
}

/** Moves `x` by `d` inside [lo, hi], reflecting at the ends (a triangle wave, so a big `d` can't escape). */
export function bounce(
  x: number,
  d: number,
  dir: 1 | -1,
  lo: number,
  hi: number,
): [number, 1 | -1] {
  const span = hi - lo;
  if (span <= 0) return [lo, dir];
  const period = 2 * span;
  // Unfold onto a line where moving right is positive, step, fold back.
  const u = dir === 1 ? x - lo : period - (x - lo);
  const v = (((u + d) % period) + period) % period;
  return v <= span ? [lo + v, 1] : [lo + (period - v), -1];
}

/**
 * Where a bar that spawned at `m.x0` going `m.dir0` is `ms` after it spawned, over `top` at `score`'s speed. Play
 * (`step`) and the server's replay call this with the same numbers, so they agree exactly.
 */
export function slide(
  m: Pick<Moving, "x0" | "dir0">,
  top: Bar,
  score: number,
  ms: number,
): [number, 1 | -1] {
  const [lo, hi] = rangeOf(top);
  return bounce(m.x0, (speedAt(score) * ms) / 1000, m.dir0, lo, hi);
}

export type Landing =
  | { readonly kind: "perfect" }
  | { readonly kind: "over" }
  | { readonly kind: "cut"; readonly kept: Bar };

/** How far (units) from the top bar a drop at `score` is still perfect, on a top bar `topW` wide. */
export function perfectWindow(score: number, topW: number): number {
  const bySpeed = Math.max(STACK.perfect.minPx, (speedAt(score) * STACK.perfect.ms) / 1000);
  return Math.min(bySpeed, topW - STACK.minOverlap);
}

/**
 * What a bar of width `w` dropped at `x` on `top` at `score` does: perfect, cut (the overlap is kept) or game over.
 * Play (`step`) and the server's replay call this with the same numbers.
 */
export function land(top: Bar, x: number, w: number, score: number): Landing {
  if (Math.abs(x - top.x) <= perfectWindow(score, top.w)) return { kind: "perfect" };
  const left = Math.max(x, top.x);
  const overlap = Math.min(x + w, top.x + top.w) - left;
  if (!(overlap >= STACK.minOverlap)) return { kind: "over" };
  return { kind: "cut", kept: { x: left, w: overlap } };
}

function drop(s: StackState): StackState {
  const top = topOf(s);
  const m = s.moving;
  const level = s.bars.length;
  const drops = s.drops + 1;
  const landing = land(top, m.x, m.w, s.score);
  const at = s.sinceSpawn;
  if (landing.kind === "perfect") {
    const [moving, rng] = spawn(top, s.rng);
    return {
      ...s,
      rng,
      bars: [...s.bars, top],
      moving,
      sinceSpawn: 0,
      score: s.score + 1,
      perfects: s.perfects + 1,
      drops,
      lastDrop: { at: s.t, perfect: true, overlap: top.w, sinceSpawn: at },
    };
  }
  if (landing.kind === "over") {
    const fall: Slice = { x: m.x, w: m.w, level, y: 0, vy: 0, age: 0 };
    return {
      ...s,
      phase: "over",
      drops,
      slices: [...s.slices, fall],
      lastDrop: { at: s.t, perfect: false, overlap: 0, sinceSpawn: at },
    };
  }
  const { kept } = landing;
  const left = kept.x;
  const overlap = kept.w;
  const cut: Slice =
    m.x < top.x
      ? { x: m.x, w: m.w - overlap, level, y: 0, vy: 0, age: 0 }
      : { x: left + overlap, w: m.w - overlap, level, y: 0, vy: 0, age: 0 };
  const [moving, rng] = spawn(kept, s.rng);
  return {
    ...s,
    rng,
    bars: [...s.bars, kept],
    moving,
    sinceSpawn: 0,
    score: s.score + 1,
    drops,
    slices: [...s.slices, cut],
    lastDrop: { at: s.t, perfect: false, overlap, sinceSpawn: at },
  };
}

/**
 * One frame. The drop is applied first, at the position the player saw, then time moves on. Never mutates `s`.
 * `dt` is clamped to `maxDtMs`; reduced motion changes only the effects (slices fade, the camera jumps), never the
 * game's speed.
 */
export function step(
  s: StackState,
  input: StepInput,
  dtMs: number,
  opts: StepOptions = {},
): StackState {
  const dt = Math.min(Math.max(dtMs, 0), STACK.maxDtMs);
  const reduced = opts.reduced === true;
  let g = s;
  if (input.drop && g.phase === "playing" && g.sinceSpawn >= STACK.spawnGuardMs) g = drop(g);

  const sinceSpawn = g.sinceSpawn + dt;
  let moving = g.moving;
  if (g.phase === "playing") {
    const [x, dir] = slide(moving, topOf(g), g.score, sinceSpawn);
    moving = { ...moving, x, dir };
  }

  const life = reduced ? STACK.slice.fadeMs : STACK.slice.fallMs;
  const sec = dt / 1000;
  const slices = g.slices.length
    ? g.slices
        .map((c) =>
          reduced
            ? { ...c, age: c.age + dt }
            : {
                ...c,
                age: c.age + dt,
                vy: c.vy + STACK.slice.gravity * sec,
                y: c.y + c.vy * sec + 0.5 * STACK.slice.gravity * sec * sec,
              },
        )
        .filter((c) => c.age < life)
    : g.slices;

  const target = Math.max(0, g.score - STACK.cameraLag);
  const camera = reduced
    ? target
    : target - (target - g.camera) * Math.exp(-dt / STACK.cameraTauMs);

  return {
    ...g,
    moving,
    sinceSpawn,
    slices,
    t: g.t + dt,
    camera: Math.abs(target - camera) < 1e-3 ? target : camera,
  };
}
