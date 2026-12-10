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
};
