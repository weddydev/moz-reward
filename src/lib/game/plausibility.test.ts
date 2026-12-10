import { describe, expect, it } from "vitest";
import { PLAY, playBounds, validatePlay } from "./plausibility";
import { perfectWindow, speedAt, STACK } from "./stack";
import { recordGame } from "../../../tests/support/game-plays";

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
/** A plausible honest game: cuts and perfects at human pace, then a miss. */
const honest = recordGame(2_026, ["cut", "perfect", "perfect", "cut", "perfect", "cut", "over"], {
  minMs: 300,
});
const claim = { seed: honest.seed, score: honest.score, drops: honest.drops };
/** Sent `elapsed` ms after the session started. */
const sentAfter = (elapsed: number) => ({ startedAt: T0, now: T0 + elapsed });
const ok = sentAfter(honest.gameMs + 5_000);

describe("[P4-07] validatePlay: each bound at its boundary", () => {
  it("[P4-07] an honest game passes with its score, perfects and game time", () => {
    expect(honest.score).toBe(6);
    expect(validatePlay(claim, ok)).toEqual({
      ok: true,
      score: 6,
      perfects: honest.perfects,
      gameMs: honest.gameMs,
    });
  });

  it("[P4-07] max age: sent exactly 30 min after the start passes; 1 ms later is expired", () => {
    expect(PLAY.maxAgeMs).toBe(30 * 60_000);
    expect(playBounds.age(PLAY.maxAgeMs)).toBe(true);
    expect(playBounds.age(PLAY.maxAgeMs + 1)).toBe(false);
    expect(validatePlay(claim, sentAfter(PLAY.maxAgeMs))).toMatchObject({ ok: true });
    expect(validatePlay(claim, sentAfter(PLAY.maxAgeMs + 1))).toMatchObject({
      ok: false,
      reason: "expired",
    });
  });

  it("[P4-07] wall clock: game time up to server elapsed + 1 s passes; 1 ms more is refused", () => {
    expect(playBounds.clock(10_000, 9_000)).toBe(true);
    expect(playBounds.clock(10_001, 9_000)).toBe(false);
    const limit = honest.gameMs - PLAY.clockSlackMs; // elapsed at which game time = elapsed + 1 s
    expect(validatePlay(claim, sentAfter(limit))).toMatchObject({ ok: true });
    expect(validatePlay(claim, sentAfter(limit - 1))).toMatchObject({ ok: false, reason: "clock" });
  });

  it("[P4-07] spawn guard: a drop at exactly 100 ms passes; 1 ms (or any fraction) earlier is refused", () => {
    expect(PLAY.spawnGuardMs).toBe(STACK.spawnGuardMs);
    expect(playBounds.spawnGuard([STACK.spawnGuardMs, 500])).toBe(true);
    expect(playBounds.spawnGuard([STACK.spawnGuardMs - 1, 500])).toBe(false);
    expect(playBounds.spawnGuard([500, STACK.spawnGuardMs - 0.001])).toBe(false);
    const quick = recordGame(11, ["cut", "over"], { minMs: STACK.spawnGuardMs });
    expect(quick.drops[0]).toBe(STACK.spawnGuardMs);
    const quickClaim = { seed: 11, score: quick.score, drops: quick.drops };
    expect(validatePlay(quickClaim, sentAfter(60_000))).toMatchObject({ ok: true, score: 1 });
    const early = { ...quickClaim, drops: [STACK.spawnGuardMs - 1, ...quick.drops.slice(1)] };
    expect(validatePlay(early, sentAfter(60_000))).toMatchObject({
      ok: false,
      reason: "spawn_guard",
    });
  });

  it("[P4-07] min duration per score: 150 ms a bar on average passes at the limit; 1 ms less is too fast", () => {
    expect(PLAY.minMsPerBar).toBe(150);
    expect(playBounds.minDuration(1_500, 10)).toBe(true);
    expect(playBounds.minDuration(1_499, 10)).toBe(false);
    expect(playBounds.minDuration(0, 0)).toBe(true); // score 0 needs no time
    // Ten 150 ms drops claiming 10: past this bound (the replay is what refuses it) …
    const atLimit = { seed: 1, score: 10, drops: Array.from({ length: 10 }, () => 150) };
    expect(validatePlay(atLimit, sentAfter(60_000))).toMatchObject({ ok: false, reason: "replay" });
    // … and one ms less in total is refused here.
    const under = { ...atLimit, drops: [...atLimit.drops.slice(0, 9), 149] };
    expect(validatePlay(under, sentAfter(60_000))).toMatchObject({ ok: false, reason: "too_fast" });
  });

  it("[P4-07] the pace limits stay under honest play with the P4-B close geometry (time-based perfect, minOverlap 6)", () => {
    // A full-width perfect at top speed: the bar travels its width less the window from where it spawned.
    const top = speedAt(1_000);
    const fullPerfectMs = ((STACK.startW - perfectWindow(1_000, STACK.startW)) / top) * 1000;
    expect(fullPerfectMs).toBeGreaterThan(PLAY.minMsPerBar * 2); // ≈ 335 ms
    // The earliest cut at top speed (minOverlap of travel) is under the spawn guard: the guard is the floor.
    expect((STACK.minOverlap / top) * 1000).toBeLessThan(PLAY.spawnGuardMs);
    expect(PLAY.burstMinMs / PLAY.burstDrops).toBeGreaterThanOrEqual(PLAY.spawnGuardMs);
    // An honest game at a human pace (a perfect or cut the first moment it's possible from 300 ms) passes.
    const fast = recordGame(
      4_242,
      ["perfect", "cut", "perfect", "perfect", "cut", "perfect", "over"],
      {
        minMs: 300,
      },
    );
    expect(
      validatePlay(
        { seed: fast.seed, score: fast.score, drops: fast.drops },
        sentAfter(fast.gameMs + 1_000),
      ),
    ).toMatchObject({ ok: true, score: fast.score });
  });

  it("[P4-07] max stacking rate: 5 drops in exactly 600 ms pass; 1 ms less is a burst", () => {
    expect(PLAY.burstDrops).toBe(5);
    expect(PLAY.burstMinMs).toBe(600);
    expect(playBounds.burst([120, 120, 120, 120, 120])).toBe(true);
    expect(playBounds.burst([120, 120, 120, 120, 119])).toBe(false);
    expect(playBounds.burst([400, 120, 120, 120, 120, 119, 400])).toBe(false); // any window, not only the first
    expect(playBounds.burst([100, 100, 100, 100])).toBe(true); // fewer than 5 drops: no window
    // Slow start, then a burst: the total passes the per-score bound, the burst refuses it.
    const burst = { seed: 1, score: 6, drops: [5_000, 120, 120, 120, 120, 119, 200] };
    expect(validatePlay(burst, sentAfter(60_000))).toMatchObject({ ok: false, reason: "burst" });
    const steady = { ...burst, drops: [5_000, 120, 120, 120, 120, 120, 200] };
    // 600 ms passes the burst bound (whether the replay then scores it depends on the seed's geometry).
    expect(validatePlay(steady, sentAfter(60_000))).not.toMatchObject({ reason: "burst" });
  });

  it("[P4-07] seed-consistent: a claim the replay of the session's seed doesn't give, drops after the end, or no end → replay", () => {
    const at = sentAfter(honest.gameMs + 5_000);
    expect(validatePlay({ ...claim, score: claim.score + 1 }, at)).toMatchObject({
      ok: false,
      reason: "replay",
    });
    expect(validatePlay({ ...claim, score: claim.score - 1 }, at)).toMatchObject({
      ok: false,
      reason: "replay",
    });
    const after = { ...claim, drops: [...claim.drops, 400] };
    expect(validatePlay(after, sentAfter(honest.gameMs + 5_400))).toMatchObject({
      ok: false,
      reason: "replay",
    });
    const unfinished = { ...claim, drops: claim.drops.slice(0, -1) };
    expect(validatePlay(unfinished, at)).toMatchObject({ ok: false, reason: "replay" });
  });

  it("[P4-07] malformed bodies (count, values, score) are refused before anything else", () => {
    const at = sentAfter(60_000);
    const bad = (c: Partial<typeof claim>) => validatePlay({ ...claim, ...c }, at);
    expect(bad({ drops: [] })).toMatchObject({ ok: false, reason: "malformed" });
    expect(bad({ drops: Array.from({ length: PLAY.maxDrops + 1 }, () => 400) })).toMatchObject({
      reason: "malformed",
    });
    expect(bad({ drops: [400, Number.NaN] })).toMatchObject({ reason: "malformed" });
    expect(bad({ drops: [400, -1] })).toMatchObject({ reason: "malformed" });
    expect(bad({ drops: [400, PLAY.maxDropMs + 1] })).toMatchObject({ reason: "malformed" });
    expect(bad({ score: -1 })).toMatchObject({ reason: "malformed" });
    expect(bad({ score: 1.5 })).toMatchObject({ reason: "malformed" });
    expect(bad({ score: PLAY.maxScore + 1 })).toMatchObject({ reason: "malformed" });
  });

  it("[P4-07] the bounds run before the replay, in the documented order", () => {
    // Expired and too fast at once: expired wins (the cheap clock checks come first).
    const both = { seed: 1, score: 50, drops: [1_000, 1_000] };
    expect(validatePlay(both, sentAfter(PLAY.maxAgeMs + 1))).toMatchObject({ reason: "expired" });
    expect(validatePlay(both, sentAfter(10))).toMatchObject({ reason: "clock" });
    expect(validatePlay({ ...both, drops: [99, 1_000] }, sentAfter(60_000))).toMatchObject({
      reason: "spawn_guard",
    });
    expect(validatePlay(both, sentAfter(60_000))).toMatchObject({ reason: "too_fast" });
  });

  it("[P4-07] a worst-case 2001-drop game validates (and fast)", () => {
    const aims = [...Array.from({ length: 2_000 }, () => "perfect" as const), "over" as const];
    const big = recordGame(99, aims, { minMs: 150 });
    expect(big.gameMs).toBeLessThan(PLAY.maxAgeMs);
    const t0 = performance.now();
    const verdict = validatePlay(
      { seed: 99, score: big.score, drops: big.drops },
      sentAfter(big.gameMs),
    );
    expect(performance.now() - t0).toBeLessThan(50);
    expect(verdict).toMatchObject({ ok: true, score: 2_000, perfects: 2_000 });
  });
});
