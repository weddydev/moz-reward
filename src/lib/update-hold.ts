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

let starting = false;

/**
 * True from the tap on "Update" until the new version starts (or the tap is forgotten). Meanwhile the app sends the old
 * worker nothing it can do without: in Chromium an event that reaches it just after the tap keeps it running, and the
 * new version then starts only once the old one has been idle for about half a minute (KI-370).
 */
export const updateStarting = (): boolean => starting;
export function setUpdateStarting(value: boolean): void {
  starting = value;
}

/** Test helper. */
export function __resetUpdateHolds(): void {
  holds.clear();
  starting = false;
  listeners.clear();
}
