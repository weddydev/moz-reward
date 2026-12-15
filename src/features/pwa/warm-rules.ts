/** How old the kept Wallet may get before another page than the Wallet refreshes it (P5-02). */
export const WALLET_WARM_MS = 10 * 60_000;

/** Whether the warm-up fetches again: nothing kept, too old, or from a clock that went back. */
export function needsWarm(receivedAt: number | null, now: number, maxAgeMs: number): boolean {
  if (receivedAt === null || !Number.isFinite(receivedAt) || now < receivedAt) return true;
  return now - receivedAt >= maxAgeMs;
}
