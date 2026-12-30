/**
 * Moments a new app version must not interrupt (P5-02; PRODUCT §18 "Update prompt"): while any of these is open the
 * update toast stays hidden and no reload happens. Each open flow takes a hold and releases it when it closes; the
 * update host listens. One store per tab: another tab is never reloaded by this one.
 */
export type UpdateHoldReason =
  "redeem-code" | "pending-request" | "celebration" | "approve-panel" | "member-scanner";

const holds = new Map<symbol, UpdateHoldReason>();
const listeners = new Set<() => void>();

export const updatesHeld = (): boolean => holds.size > 0;

function change(apply: () => void): void {
  const before = updatesHeld();
  apply();
  if (updatesHeld() !== before)
    for (const l of [...listeners]) {
      l();
    }
}

/** Takes a hold; the returned release is safe to call more than once (React runs effects twice in development). */
export function holdUpdates(reason: UpdateHoldReason): () => void {
  const key = Symbol(reason);
  change(() => holds.set(key, reason));
  return () => {
    change(() => holds.delete(key));
  };
}

/** Called when updates go from free to held or back. */
export function subscribeUpdateHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How long a tapped version may keep the offline copies from refreshing; far more than the old worker's half minute. */
export const UPDATE_START_MS = 5 * 60_000;

/** When "Update" was tapped, while the version it was for hasn't started. */
let startingSince: number | null = null;

/**
 * True from the tap on "Update" until the new version starts (or the tap is forgotten), for five minutes at most: a
 * version that never starts must not leave the phone without a fresh card and Wallet (P5-14). Meanwhile the app sends the old
 * worker nothing it can do without: in Chromium an event that reaches it just after the tap keeps it running, and the
 * new version then starts only once the old one has been idle for about half a minute (KI-370).
 */
export const updateStarting = (): boolean =>
  startingSince !== null && Date.now() - startingSince < UPDATE_START_MS;
export function setUpdateStarting(value: boolean): void {
  startingSince = value ? Date.now() : null;
}

/** Test helper. */
export function __resetUpdateHolds(): void {
  holds.clear();
  startingSince = null;
  listeners.clear();
}
