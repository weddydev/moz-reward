import { describe, expect, it } from "vitest";
import { replayGame } from "./replay";
import { newGame, STACK, type StackState, step } from "./stack";
import { recordGame } from "../../../tests/support/game-plays";

/**
 * Plays a game through `step` the way the browser does: frames of `hz` (with stalls every so often), a tap now and
 * then; returns the final state and the `sinceSpawn` the client records at each drop.
 */
function playRecorded(
  seed: number,
  hz: number,
  { stallEvery = 0, tapEvery = 29 }: { stallEvery?: number; tapEvery?: number } = {},
): { g: StackState; drops: number[] } {
  let g = newGame(seed);
  const drops: number[] = [];
  let r = seed * 2_654_435_761;
  for (let i = 0; i < 200_000 && g.phase === "playing"; i += 1) {
    r = (Math.imul(r, 1_103_515_245) + 12_345) & 0x7fffffff;
    const jitter = ((r % 1_000) / 1_000 - 0.5) * 2; // ±1 ms of frame jitter
    const dt = stallEvery && i % stallEvery === stallEvery - 1 ? 180 : 1000 / hz + jitter;
    const before = g;
    g = step(g, { drop: r % tapEvery === 0 }, dt);
    if (g.drops !== before.drops) drops.push(g.lastDrop!.sinceSpawn);
  }
  return { g, drops };
}

describe("[P4-07] replayGame (seed + drop times → the same game)", () => {
  it.each([
    [30, 0],
    [60, 0],
    [144, 0],
    [60, 37], // stalls: a 180 ms frame (clamped to 50) every 37 frames
    [144, 101],
  ])(
    "[P4-07] a game recorded through step at %i Hz (stall every %i) replays exactly",
    (hz, stallEvery) => {
      for (let seed = 1; seed <= 12; seed += 1) {
        const { g, drops } = playRecorded(seed * 7_331, hz, { stallEvery });
        expect(g.phase).toBe("over");
        const replay = replayGame(g.seed, drops);
        expect(replay).toEqual({
          score: g.score,
          perfects: g.perfects,
          overAt: drops.length - 1,
          badAt: -1,
        });
      }
    },
  );

  it("[P4-07] a JSON round trip of the drop times changes nothing (exact doubles)", () => {
    const { g, drops } = playRecorded(424_242, 60, { stallEvery: 13 });
    const sent = JSON.parse(JSON.stringify({ drops })) as { drops: number[] };
    expect(replayGame(g.seed, sent.drops).score).toBe(g.score);
  });

  it("[P4-07] drops after the game ended are visible (overAt before the last drop)", () => {
    const game = recordGame(5, ["cut", "perfect", "over"]);
    const extra = [...game.drops, 500, 500];
    const replay = replayGame(5, extra);
    expect(replay.overAt).toBe(game.drops.length - 1);
    expect(replay.score).toBe(game.score);
  });

  it("[P4-07] drops that run out before the game ends: overAt -1", () => {
    const game = recordGame(5, ["cut", "perfect", "over"]);
    expect(replayGame(5, game.drops.slice(0, -1)).overAt).toBe(-1);
  });

  it("[P4-07] a drop the engine would ignore (before the spawn guard, not finite) stops the replay", () => {
    expect(replayGame(1, [STACK.spawnGuardMs - 0.001]).badAt).toBe(0);
    expect(replayGame(1, [Number.NaN]).badAt).toBe(0);
    expect(replayGame(1, [Number.POSITIVE_INFINITY]).badAt).toBe(0);
  });

  it("[P4-07] the score is a function of the drop times only: the seed picks sides, the game mirrors", () => {
    // A bar from the right is the mirror image of one from the left about the top bar's centre, so overlaps,
    // perfects and the end are the same for every seed. The seed binds a body to its session (seed_mismatch in
    // the service) and picks what the player sees; DECISIONS 10 Dec (P4-07 step B).
    const game = recordGame(77, ["cut", "cut", "perfect", "cut", "over"]);
    for (const seed of [78, 79, 80, 81, -5, 2_147_483_647])
      expect(replayGame(seed, game.drops)).toEqual(replayGame(77, game.drops));
  });

  it("[P4-07] worst case: a 2001-drop game replays in O(drops), well under 50 ms", () => {
    const aims = [...Array.from({ length: 2_000 }, () => "perfect" as const), "over" as const];
    const game = recordGame(31_337, aims, { minMs: 150 });
    expect(game.drops).toHaveLength(2_001);
    expect(game.score).toBe(2_000);
    replayGame(game.seed, game.drops); // warm the JIT
    const t0 = performance.now();
    const replay = replayGame(game.seed, game.drops);
    const ms = performance.now() - t0;
    expect(replay).toMatchObject({ score: 2_000, perfects: 2_000, overAt: 2_000 });
    expect(ms).toBeLessThan(50);
  });
});
