/**
 * A finished game's score that couldn't be sent yet (P4-07 plan §3, design check SHOULD 7). Kept on the device, one
 * per account, until it is answered: the client sends it once on the next online event, and always before it starts
 * a new game, because a new start supersedes the open session and the kept score would then never count. Only the
 * submit body (ids, seed, score, drop times): nothing personal. Blocked or full storage keeps nothing and never
 * breaks a game. What is still lost is accepted (DECISIONS 10 Dec, P4-07 step D): a score that can't be sent before
 * the next start (offline, then a new online game).
 */
export type PendingSubmit = {
  sessionId: string;
  seed: number;
  score: number;
  drops: number[];
  /**
   * When the session started on this device (epoch ms, taken before the start was asked for, so never later than
   * the server's start): the server scores a session only within `PLAY.maxAgeMs` of its start, so a body older than
   * `KEPT_MAX_AGE_MS` is dropped, never sent (P4-B close C1: sending it would be refused and flag an honest player).
   * Never sent itself (`wireBody`).
   */
  startedAt: number;
};

/**
 * The server's age limit (`PLAY.maxAgeMs`, 30 min) less a minute's slack for the send's own trip (a unit test ties
 * the two; not imported, so the page chunk doesn't carry the engine).
 */
export const KEPT_MAX_AGE_MS = 29 * 60_000;

/** True when a game that started at `startedAt` can no longer count by `now` (don't send it). */
export const tooOldToCount = (body: Pick<PendingSubmit, "startedAt">, now: number): boolean =>
  now - body.startedAt > KEPT_MAX_AGE_MS;

/** What `submitGameScore` takes (its schema is strict): the body without the device's start time. */
export const wireBody = ({
  sessionId,
  seed,
  score,
  drops,
}: PendingSubmit): Omit<PendingSubmit, "startedAt"> => ({ sessionId, seed, score, drops });

export const pendingKey = (userId: string): string => `moz.game.pending.${userId}`;

const isPending = (v: unknown): v is PendingSubmit => {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.sessionId === "string" &&
    typeof p.startedAt === "number" &&
    Number.isFinite(p.startedAt) &&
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

/**
 * Drops the kept score of session `sessionId` only (compare-and-delete, P4-B close C2): a late answer for an earlier
 * game must not delete the score of a later one kept meanwhile.
 */
export function dropPending(storage: Storage | null, key: string, sessionId: string): void {
  try {
    if (readPending(storage, key)?.sessionId === sessionId) storage?.removeItem(key);
  } catch {
    // Nothing to do: a stale body is answered "replaced by a newer game" and dropped next time.
  }
}

/**
 * Starts a new game after sending any kept score first (SHOULD 7). The kept body is dropped once the server answered
 * it (whatever the answer) or once the new start succeeded (the old session is superseded, so it can never count);
 * a send that failed to arrive and a start that failed both keep it for the next online moment. A body too old to
 * count is dropped unsent. Only the body read here is dropped, never one kept meanwhile.
 */
export async function startAfterPending<S>(opts: {
  storage: Storage | null;
  key: string;
  now: () => number;
  /** Sends a kept body; true when the server answered (any answer), false when it never arrived. */
  send: (body: PendingSubmit) => Promise<boolean>;
  start: () => Promise<S | null>;
}): Promise<S | null> {
  const kept = readPending(opts.storage, opts.key);
  if (kept && tooOldToCount(kept, opts.now())) dropPending(opts.storage, opts.key, kept.sessionId);
  else if (kept && (await opts.send(kept).catch(() => false)))
    dropPending(opts.storage, opts.key, kept.sessionId);
  const started = await opts.start();
  if (started !== null && kept) dropPending(opts.storage, opts.key, kept.sessionId);
  return started;
}
