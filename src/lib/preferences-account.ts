import {
  type AccountPreferences,
  type AccountState,
  applyMotionPreference,
  deviceValues,
  type MotionPreference,
  notify,
  type PreferenceSaver,
  push,
  readMarker,
  reread,
  setSaver,
  storeMotion,
  storeSound,
  STORAGE_KEYS,
  type SyncState,
  writeMarker,
} from "./preferences";
import { forgetAccountPreferences } from "./preferences-forget";

/**
 * The device's preferences against the signed-in customer's profile, the system setting and other tabs. Nothing here
 * is needed for the first paint or the first tap, so it is fetched right after hydration
 * (`features/preferences/after-hydration.ts`) and no page's first load carries it (P5-09).
 */

const QUERY = "(prefers-reduced-motion: reduce)";

const motionFromAccount = (value: boolean | null): MotionPreference =>
  value === null ? "system" : value ? "reduce" : "full";

export type DevicePreferences = AccountPreferences & { sync: SyncState };

export type SyncPlan = {
  /** Values this device takes from the profile (null = nothing to change). */
  adopt: AccountPreferences | null;
  /** Send the device's (post-adopt) values to the profile. */
  push: boolean;
};

/**
 * Device vs profile, decided once per page load and after sign-in (P0-08 AC 8):
 * - `pending`: a change made on this device never reached the profile → the device wins and is sent again.
 * - `synced`: this device already follows the profile → take the profile's values, "no choice" included.
 * - neither (choices made signed out): per setting, the profile's choice wins when it has one; otherwise the
 *   device's choice is kept and saved to the profile.
 */
export function reconcile(device: DevicePreferences, account: AccountPreferences): SyncPlan {
  if (device.sync === "pending") return { adopt: null, push: true };
  if (device.sync === "synced") {
    const same = device.reduceMotion === account.reduceMotion && device.soundOn === account.soundOn;
    return { adopt: same ? null : account, push: false };
  }
  const merged: AccountPreferences = {
    reduceMotion: account.reduceMotion ?? device.reduceMotion,
    soundOn: account.soundOn ?? device.soundOn,
  };
  const adopt =
    merged.reduceMotion === device.reduceMotion && merged.soundOn === device.soundOn
      ? null
      : merged;
  const push = merged.reduceMotion !== account.reduceMotion || merged.soundOn !== account.soundOn;
  return { adopt, push };
}

/**
 * Called once the server's answer about the caller is known (page load, and again after sign-in / sign-out).
 * Returns the save in flight, if any (tests await it).
 */
export function connectAccount(account: AccountState, save: PreferenceSaver): Promise<void> {
  if (account === "unknown") return Promise.resolve(); // couldn't read the profile: change nothing
  if (account === "none") {
    // Also a session that ended by itself: the next person on this phone gets none of the last one's choices.
    setSaver(null);
    forgetAccountPreferences();
    return Promise.resolve();
  }
  setSaver({ save, owner: account.owner });
  // Somebody else's choices, with no signed-out page in between (a sign-in link opened in the same browser).
  const { owner } = readMarker();
  if (owner !== null && owner !== account.owner) forgetAccountPreferences();
  const plan = reconcile({ ...deviceValues(), sync: readMarker().sync }, account);
  if (plan.adopt) {
    storeMotion(motionFromAccount(plan.adopt.reduceMotion));
    storeSound(plan.adopt.soundOn);
    notify();
  }
  if (plan.push) return push();
  writeMarker("synced", account.owner);
  return Promise.resolve();
}

/**
 * Follows the system setting while the page is open (it can change mid-burst): re-applies `<html class="rm">`
 * and tells the hooks. Returns the cleanup. Started once by `after-hydration.ts`.
 */
export function watchSystemMotion(): () => void {
  const mql = window.matchMedia(QUERY);
  const onChange = (): void => {
    applyMotionPreference();
  };
  mql.addEventListener("change", onChange);
  // It starts in the after-hydration chunk, which can land after a system change (CI 50712707062) or, after a failed
  // load, much later (P5-C close): catch up first.
  onChange();
  return () => {
    mql.removeEventListener("change", onChange);
  };
}

/**
 * Keeps this tab in step with other tabs (the `storage` event fires only in the tabs that did not write).
 * Returns the cleanup. Started once by `after-hydration.ts`.
 */
export function watchOtherTabs(): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== STORAGE_KEYS.motion && event.key !== STORAGE_KEYS.sound)
      return;
    reread();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
  };
}
