import { replayGame } from "./replay";
import { STACK } from "./stack";

/**
 * Plausibility bounds for a submitted Stack the Gold score (P4-07, PRODUCT §12 "min game duration per score").
 * Code constants, not settings: an editor can't weaken anti-cheat (plan §9). Times are the server's: `startedAt`
 * is the session row's `started_at` (DB `now()`), `now` the server's clock at submit; the client sends only the
 * `sinceSpawn` of each drop (game time, clamped frames, so it never runs ahead of real time).
 */
export const PLAY = {
  /** Body bounds (zod checks the same; repeated here so the pure check is total). */
  maxDrops: 2_001,
  maxScore: 2_000,
  maxDropMs: 600_000,
  /** A session is scored only within this long of its start. */
  maxAgeMs: 30 * 60_000,
  /** Game time may exceed the server's elapsed time by this much (network and timer edges). */
  clockSlackMs: 1_000,
  /** The engine ignores taps before this. */
  spawnGuardMs: STACK.spawnGuardMs,
  /**
   * Average time a bar, at least: the human floor, above the engine's 100 ms guard. A perfect drop of a full-width
   * bar at top speed takes 360 ms; honest play is far above 150 ms a bar (DECISIONS 10 Dec, P4-07 step B).
   */
  minMsPerBar: 150,
  /** Any `burstDrops` drops in a row take at least `burstMinMs` (≤ ~8 bars a second in a burst). */
  burstDrops: 5,
  burstMinMs: 600,
} as const;

/** Why a score was refused. Server-side only: the player sees one generic line (design check SHOULD 4). */
export type RejectReason =
  "malformed" | "expired" | "clock" | "spawn_guard" | "too_fast" | "burst" | "replay";

export type PlayClaim = {
  readonly seed: number;
  readonly score: number;
  readonly drops: readonly number[];
};
/** Server times (epoch ms). */
export type PlayClock = { readonly startedAt: number; readonly now: number };

export type PlayVerdict =
  | { ok: true; score: number; perfects: number; gameMs: number }
  | { ok: false; reason: RejectReason; gameMs: number };

/** Each bound alone, true = within it (unit-tested at its boundary). */
export const playBounds = {
  age: (elapsedMs: number): boolean => elapsedMs <= PLAY.maxAgeMs,
  clock: (gameMs: number, elapsedMs: number): boolean => gameMs <= elapsedMs + PLAY.clockSlackMs,
  spawnGuard: (drops: readonly number[]): boolean => drops.every((d) => d >= PLAY.spawnGuardMs),
  minDuration: (gameMs: number, score: number): boolean => gameMs >= score * PLAY.minMsPerBar,
  burst: (drops: readonly number[]): boolean => {
    for (let i = 0; i + PLAY.burstDrops <= drops.length; i += 1) {
      let span = 0;
      for (const d of drops.slice(i, i + PLAY.burstDrops)) span += d;
      if (span < PLAY.burstMinMs) return false;
    }
    return true;
  },
} as const;

function wellFormed({ seed, score, drops }: PlayClaim): boolean {
  if (!Number.isInteger(seed) || seed < -2_147_483_648 || seed > 2_147_483_647) return false;
  if (!Number.isInteger(score) || score < 0 || score > PLAY.maxScore) return false;
  if (drops.length < 1 || drops.length > PLAY.maxDrops) return false;
  return drops.every((d) => Number.isFinite(d) && d >= 0 && d <= PLAY.maxDropMs);
}

/**
 * Checks a submitted score, cheapest first: the body's shape, then the bounds on server time (age, wall clock),
 * the spawn guard, the time per bar and the burst rate, and only then the replay (O(drops), `replay.ts`). The
 * first failing check is the reason.
 */
export function validatePlay(claim: PlayClaim, clock: PlayClock): PlayVerdict {
  if (!wellFormed(claim)) return { ok: false, reason: "malformed", gameMs: 0 };
  const { seed, score, drops } = claim;
  let gameMs = 0;
  for (const d of drops) gameMs += d;
  const elapsed = clock.now - clock.startedAt;
  const fail = (reason: RejectReason): PlayVerdict => ({ ok: false, reason, gameMs });
  if (!playBounds.age(elapsed)) return fail("expired");
  if (!playBounds.clock(gameMs, elapsed)) return fail("clock");
  if (!playBounds.spawnGuard(drops)) return fail("spawn_guard");
  if (!playBounds.minDuration(gameMs, score)) return fail("too_fast");
  if (!playBounds.burst(drops)) return fail("burst");
  const replay = replayGame(seed, drops);
  if (replay.badAt >= 0 || replay.overAt !== drops.length - 1 || replay.score !== score)
    return fail("replay");
  return { ok: true, score, perfects: replay.perfects, gameMs };
}
