import { describe, expect, it } from "vitest";
import { implausibleGamePattern } from "@/lib/fraud/rules";
import { PLAY, validatePlay } from "@/lib/game/plausibility";
import { replayGame } from "@/lib/game/replay";
import * as engine from "@/lib/game/stack";
import { MIN_DROP_MS, loadPlay } from "../../tests/load/lib/game-play.js";
import * as copy from "../../tests/load/lib/stack-engine.js";

/**
 * P4-10 step F (criterion 3): the k6 smoke's games must be scored like a person's (never `unverified`, which would
 * write a fraud flag per play on staging) and never trip fraud rule 8 (the perfect-drop pattern).
 */
describe("[P4-10] k6 load play (tests/load/lib/game-play.js)", () => {
  it("[P4-10] every play over many seeds passes validatePlay with its claimed score, as the server checks it", () => {
    for (let i = 0; i < 400; i++) {
      const seed = (Math.imul(i, 2_654_435_761) ^ 0x5bd1e995) | 0;
      const target = 1 + (i % 5);
      const play = loadPlay(seed, target);
      expect(play.score, String(seed)).toBe(target);
      expect(play.drops).toHaveLength(target + 1);
      expect(Math.min(...play.drops)).toBeGreaterThanOrEqual(MIN_DROP_MS);
      // The submit waits until the session is at least this old (the server's clock bound).
      const verdict = validatePlay(play, { startedAt: 0, now: play.gameMs });
      expect(verdict, String(seed)).toEqual({
        ok: true,
        score: target,
        perfects: 0,
        gameMs: play.gameMs,
      });
      expect(replayGame(seed, play.drops).perfects).toBe(0);
      expect(implausibleGamePattern({ perfects: play.perfects, drops: play.drops.length })).toBe(
        false,
      );
    }
  });

  it("[P4-10] a submit sooner than the game took is refused by the server's clock bound (the smoke waits)", () => {
    const play = loadPlay(12_345, 3);
    expect(validatePlay(play, { startedAt: 0, now: play.gameMs - PLAY.clockSlackMs - 1 })).toEqual({
      ok: false,
      reason: "clock",
      gameMs: play.gameMs,
    });
  });

  it("[P4-10] only a small whole target is accepted", () => {
    for (const bad of [0, 11, 1.5, Number.NaN]) expect(() => loadPlay(1, bad)).toThrow(RangeError);
  });

  it("[P4-10] the k6 engine copy answers exactly as src/lib/game/stack.ts (spawn, slide, land)", () => {
    expect(copy.BASE).toEqual(engine.BASE);
    let rng = 987_654_321;
    let top: { x: number; w: number } = engine.BASE;
    for (let i = 0; i < 3_000; i++) {
      expect(copy.spawn(top, rng)).toEqual(engine.spawn(top, rng));
      const [m, nextRng] = engine.spawn(top, rng);
      rng = nextRng;
      const score = i % 45;
      const ms = (i * 37) % 4_400;
      expect(copy.slide(m, top, score, ms)).toEqual(engine.slide(m, top, score, ms));
      const [x] = engine.slide(m, top, score, ms);
      expect(copy.land(top, x, m.w, score)).toEqual(engine.land(top, x, m.w, score));
      // Every bar width from the base down to the over edge.
      top = { x: 40 + (i % 60), w: 150 - (i % 146) };
    }
  });
});
