/**
 * The personal best on this device (P4-06), one per account so a shared phone keeps them apart. A plain number in
 * localStorage, nothing personal; P4-07's server-issued game sessions add the best across devices. Storage that is
 * blocked or full (private browsing) reads as 0 and never breaks a game.
 */
export const bestKey = (userId: string): string => `moz.game.best.${userId}`;

export function readBest(storage: Storage | null, key: string): number {
  try {
    const n = Number(storage?.getItem(key) ?? 0);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function recordScore(
  storage: Storage | null,
  key: string,
  score: number,
): { best: number; isNew: boolean } {
  const before = readBest(storage, key);
  if (score <= before) return { best: before, isNew: false };
  try {
    storage?.setItem(key, String(score));
  } catch {
    // Not kept, but this game still shows it.
  }
  return { best: score, isNew: true };
}
