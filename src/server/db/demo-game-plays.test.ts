import { describe, expect, it } from "vitest";
import { implausibleGamePattern } from "@/lib/fraud/rules";
import { validatePlay } from "@/lib/game/plausibility";
import { demoPlay, MIN_DROP_MS } from "@/server/db/demo-game-plays";

/** A seed like the session's (a signed 32-bit int), spread over the range. */
const seedAt = (i: number): number => (Math.imul(i + 1, 0x9e3779b1) | 0) >> 0;

describe("[P4-10] demo leaderboard plays (step D1, security design check HIGH 2)", () => {
  it("passes validatePlay with exactly the target score, never trips the fraud pattern, over many seeds", () => {
    for (let i = 0; i < 300; i += 1) {
      const seed = seedAt(i);
      const target = 3 + (i % 37);
      const play = demoPlay(seed, target);
      expect(play.score).toBe(target);
      const verdict = validatePlay(
        { seed, score: play.score, drops: play.drops },
        { startedAt: 0, now: play.gameMs },
      );
      expect(verdict, `seed ${String(seed)} target ${String(target)}`).toMatchObject({
        ok: true,
        score: target,
        perfects: play.perfects,
      });
      expect(implausibleGamePattern({ perfects: play.perfects, drops: play.drops.length })).toBe(
        false,
      );
      expect(play.perfects / play.drops.length).toBeLessThan(0.5);
      expect(Math.min(...play.drops)).toBeGreaterThanOrEqual(MIN_DROP_MS);
    }
    // 300 full game simulations: ~1 s alone, 6.1 s under CI's coverage run (KI-127).
  }, 30_000);

  it("is refused before its game time has passed in wall time (the seed must really wait)", () => {
    const play = demoPlay(seedAt(7), 12);
    expect(
      validatePlay(
        { seed: play.seed, score: play.score, drops: play.drops },
        { startedAt: 0, now: play.gameMs - 2_000 },
      ),
    ).toMatchObject({ ok: false, reason: "clock" });
  });

  it("refuses a target that isn't a whole number of at least 1", () => {
    for (const bad of [0, -1, 2.5, Number.NaN]) expect(() => demoPlay(1, bad)).toThrow(RangeError);
  });
});
