import { PLAY, type RejectReason } from "./plausibility";

/**
 * Stack the Gold sessions as the database stores them (P4-07, plan docs/plans/p4-07.md §2; migration 0121). The
 * schema's CHECKs and the guard read these lists, so the code and the database agree on every value.
 */

/**
 * `open` until scored or rejected once; a newer start supersedes the caller's open one. `voided` (P4-08, C-307): an
 * admin took a scored game off the board after a fraud flag; its bonus stays (H3).
 */
export const GAME_SESSION_STATUSES = [
  "open",
  "scored",
  "rejected",
  "superseded",
  "voided",
] as const;
export type GameSessionStatus = (typeof GAME_SESSION_STATUSES)[number];

/** A rewarded play's bonus: `pending` at submit, then the worker pays it or refuses it. */
export const GAME_REWARD_STATUSES = ["pending", "paid", "refused"] as const;
export type GameRewardStatus = (typeof GAME_REWARD_STATUSES)[number];

/** Why a session was rejected: a plausibility bound (`plausibility.ts`) or a seed that isn't the session's. */
export const GAME_REJECT_REASONS = [
  "malformed",
  "expired",
  "clock",
  "spawn_guard",
  "too_fast",
  "burst",
  "replay",
  "seed_mismatch",
] as const satisfies readonly (RejectReason | "seed_mismatch")[];
export type GameRejectReason = (typeof GAME_REJECT_REASONS)[number];

/** Why a refused score became a `game_score_implausible` flag (P4-07): a rejection, or a session that isn't the player's / was already scored. */
export const GAME_FLAG_REASONS = [
  ...GAME_REJECT_REASONS,
  "unknown_session",
  "resubmitted",
] as const;
export type GameFlagReason = (typeof GAME_FLAG_REASONS)[number];

/** A session is scored only within this long of its start (the guard repeats it). */
export const GAME_SESSION_MAX_AGE_MINUTES = PLAY.maxAgeMs / 60_000;

/** The anonymous board handle ("Stacker 4821"): four digits, drawn by the database once per account. */
export const GAME_HANDLE = { min: 1_000, max: 9_999 } as const;
