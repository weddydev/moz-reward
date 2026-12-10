import type { StartEligibility } from "@/lib/game/rewards";

/** A shop the customer can play Stack the Gold for (P4-06 picker). */
export type GameShop = { shopId: string; name: string; logoUrl: string | null };

/** What a finished game reports to the page. */
export type GameResult = {
  score: number;
  perfects: number;
  /** Game time (ms) and drops, for the score check (P4-07). */
  durationMs: number;
  drops: number;
  seed: number;
  /** Each drop's `sinceSpawn` (ms, exact): what `submitGameScore` sends for the server's replay (P4-07). */
  dropTimes: number[];
};

/** A shop on the start screen: what a play there earns, why (or why not), and the player's rank this week (P4-07). */
export type GameStartShop = GameShop & {
  /** Reach `threshold` for `bonusGold` (the snapshot a rewarded start would keep); null when the shop gives none. */
  offer: { threshold: number; bonusGold: number } | null;
  status: StartEligibility;
  /** The player's rank on the shop's board this week (opted in and on it), else null. */
  weeklyRank: number | null;
};

/** Everything the start screen says before play (P4-07 plan §4, C-306). */
export type GameStart = {
  /** The best kept with the account (every device's scored games). */
  best: number;
  optedIn: boolean;
  /** Rewarded plays left today across every shop (UK day). */
  playsLeftToday: number;
  shops: GameStartShop[];
};

/** A scored game's reward outcome (P4-07 plan §3 step 5). */
export type GameReward = "coming" | "already_today" | "below_threshold" | "practice" | null;

/**
 * What the player is told about a sent score. Every failure (unknown or another player's session, wrong seed, a
 * different body on a used session, a plausibility bound) is the same `unverified` ("We couldn't verify this
 * score"): the reason codes stay on the server (session row, flag, logs; design check SHOULD 4).
 */
export type SubmitAnswer =
  | {
      status: "scored";
      score: number;
      best: number;
      /** The player's rank on the shop's board for the game's week (opted in, a shop game, score ≥ 1). */
      weeklyRank: number | null;
      reward: GameReward;
    }
  | { status: "unverified" }
  | { status: "superseded" };
