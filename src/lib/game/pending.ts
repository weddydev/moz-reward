/**
 * A finished game's score that couldn't be sent yet (P4-07 plan §3, design check SHOULD 7). Kept on the device, one
 * per account, until it is answered: the client sends it once on the next online event, and always before it starts
 * a new game, because a new start supersedes the open session and the kept score would then never count. Only the
 * submit body (ids, seed, score, drop times): nothing personal. Blocked or full storage keeps nothing and never
 * breaks a game. What is still lost is accepted (DECISIONS 10 Dec, P4-07 step D): a score that can't be sent before
 * the next start (offline, then a new online game).
 */
export type PendingSubmit = { sessionId: string; seed: number; score: number; drops: number[] };

export const pendingKey = (userId: string): string => `moz.game.pending.${userId}`;

const isPending = (v: unknown): v is PendingSubmit => {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.sessionId === "string" &&
    Number.isInteger(p.seed) &&
    Number.isInteger(p.score) &&
    Array.isArray(p.drops) &&
    p.drops.every((d) => typeof d === "number" && Number.isFinite(d))
  );
};

export function keepPending(storage: Storage | null, key: string, body: PendingSubmit): void {
  try {
    storage?.setItem(key, JSON.stringify(body));
  } catch {
    // Not kept: the score is lost if this send fails, as an offline game is.
  }
}

export function readPending(storage: Storage | null, key: string): PendingSubmit | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return isPending(v) ? v : null;
  } catch {
    return null;
  }
}

export function dropPending(storage: Storage | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Nothing to do: a stale body is answered "replaced by a newer game" and dropped next time.
  }
}

/**
 * Starts a new game after sending any kept score first (SHOULD 7). The kept body is dropped once the server answered
 * it (whatever the answer) or once the new start succeeded (the old session is superseded, so it can never count);
 * a send that failed to arrive and a start that failed both keep it for the next online moment.
 */
export async function startAfterPending<S>(opts: {
  storage: Storage | null;
  key: string;
  /** Sends a kept body; true when the server answered (any answer), false when it never arrived. */
  send: (body: PendingSubmit) => Promise<boolean>;
  start: () => Promise<S | null>;
}): Promise<S | null> {
  const kept = readPending(opts.storage, opts.key);
  if (kept && (await opts.send(kept).catch(() => false))) dropPending(opts.storage, opts.key);
  const started = await opts.start();
  if (started !== null) dropPending(opts.storage, opts.key);
  return started;
}
