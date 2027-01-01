import { useSyncExternalStore } from "react";
import { MOTION_ATTRIBUTE, RM_CLASS, STORAGE_KEYS } from "./preferences-prepaint";

/**
 * Per-device display preferences (DESIGN §9, §13): reduced motion and sounds.
 *
 * - Motion = the system `prefers-reduced-motion`, overridden by the user's choice. The choice is mirrored to
 *   `<html data-reduce-motion="true|false">` (absent = follow the system), which is what the CSS reads. The
 *   inline `PREPAINT_SCRIPT` sets the attribute before first paint; this module keeps it right afterwards.
 * - Sounds default to on; "off" is stored.
 * - Signed-in customers also keep both in their profile. `connectAccount` (`preferences-account.ts`) reconciles
 *   device and profile (see `reconcile`), and every later change is saved through the `saver` given there.
 *
 * Storage can be blocked (private mode): every read falls back to the default and nothing throws.
 */
export type MotionPreference = "system" | "reduce" | "full";

/** The profile's copy: null = no choice (motion follows the system, sounds are on). */
export type AccountPreferences = { reduceMotion: boolean | null; soundOn: boolean | null };

/** The signed-in customer's profile, and whose it is: a one-way tag (`cardOwnerTag`), never the account's id. */
export type AccountProfile = AccountPreferences & { owner: string };

/** What the server knows about the caller: a customer profile, none (signed out / staff only), or unknown. */
export type AccountState = AccountProfile | "none" | "unknown";

/** Saves the device's choices to the profile. Resolves `saved: false` when the caller has no profile. */
export type PreferenceSaver = (
  values: AccountPreferences,
) => Promise<{ ok: true; saved: boolean } | { ok: false }>;

/**
 * Where this device stands against the profile: `synced` = its values are the profile's; `pending` = a change
 * made here has not reached the profile yet (sent again on the next page load); absent = device-only choices.
 * Stored with the profile's owner tag, `synced:<tag>`: the next person on this browser is not sent, or kept waiting
 * for, the last one's choices (P5-14). A marker from before has no tag and counts as the signed-in customer's own.
 */
export type SyncState = "synced" | "pending" | null;

export { MOTION_ATTRIBUTE, PREPAINT_SCRIPT, RM_CLASS, STORAGE_KEYS } from "./preferences-prepaint";

const QUERY = "(prefers-reduced-motion: reduce)";

function readKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* storage blocked: the choice still applies to this page */
  }
}

/* ---- device state ---- */

// Storage blocked → the choice lives in memory for this page only.
let memoryMotion: MotionPreference | null = null;
let memorySound: boolean | null = null;

export function readMotionPreference(): MotionPreference {
  if (typeof window === "undefined") return "system";
  if (memoryMotion) return memoryMotion;
  const v = readKey(STORAGE_KEYS.motion);
  return v === "reduce" || v === "full" ? v : "system";
}

/** The device's stored sound choice, or null when none was made (sounds are then on). */
function readSoundChoice(): boolean | null {
  if (typeof window === "undefined") return null;
  if (memorySound !== null) return memorySound;
  const v = readKey(STORAGE_KEYS.sound);
  return v === "on" ? true : v === "off" ? false : null;
}

export const readSoundPreference = (): boolean => readSoundChoice() ?? true;

/** The marker: where this device stands, and against whose profile (null: a marker from before owners had a tag). */
export function readMarker(): { sync: SyncState; owner: string | null } {
  const [state, owner = null] = (readKey(STORAGE_KEYS.sync) ?? "").split(":");
  return state === "synced" || state === "pending"
    ? { sync: state, owner }
    : { sync: null, owner: null };
}

export function writeMarker(sync: "synced" | "pending", owner: string | null): void {
  writeKey(STORAGE_KEYS.sync, owner === null ? sync : `${sync}:${owner}`);
}

export function applyMotionPreference(pref: MotionPreference = readMotionPreference()): void {
  const root = document.documentElement;
  if (pref === "system") root.removeAttribute(MOTION_ATTRIBUTE);
  else root.setAttribute(MOTION_ATTRIBUTE, pref === "reduce" ? "true" : "false");
  root.classList.toggle(RM_CLASS, resolveReducedMotion(pref, window.matchMedia(QUERY).matches));
}

/** Pure decision, exported for tests. */
export const resolveReducedMotion = (pref: MotionPreference, systemReduce: boolean): boolean =>
  pref === "reduce" || (pref === "system" && systemReduce);

export function isReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return resolveReducedMotion(readMotionPreference(), window.matchMedia(QUERY).matches);
}

const motionToAccount = (pref: MotionPreference): boolean | null =>
  pref === "system" ? null : pref === "reduce";
export function storeMotion(pref: MotionPreference): void {
  memoryMotion = pref;
  writeKey(STORAGE_KEYS.motion, pref === "system" ? null : pref);
  // Readable storage is the source of truth (other tabs write it); memory only covers blocked storage.
  if (readKey(STORAGE_KEYS.motion) === (pref === "system" ? null : pref)) memoryMotion = null;
  applyMotionPreference(pref);
}

export function storeSound(on: boolean | null): void {
  memorySound = on;
  const stored = on === null ? null : on ? "on" : "off";
  writeKey(STORAGE_KEYS.sound, stored);
  if (readKey(STORAGE_KEYS.sound) === stored) memorySound = null;
}

/* ---- profile sync ---- */

let saver: { save: PreferenceSaver; owner: string } | null = null;
/** Where changes are saved from now on, and whose profile that is (null: this device only). */
export function setSaver(next: { save: PreferenceSaver; owner: string } | null): void {
  // Signed out counts too: whoever connects after it is not the person who left.
  const stale = saver !== null && saver.owner !== next?.owner;
  saver = next;
  // What this page kept to itself (`someoneElsesDevice`) was the last account's: the next one gets none of it.
  if (stale) reread();
}

const listeners = new Set<() => void>();
export const notify = (): void => {
  listeners.forEach((l) => {
    l();
  });
};

export const deviceValues = (): AccountPreferences => ({
  reduceMotion: motionToAccount(readMotionPreference()),
  soundOn: readSoundChoice(),
});

export async function push(): Promise<void> {
  if (!saver) return;
  const { save, owner } = saver;
  const connected = (): boolean => saver?.owner === owner;
  writeMarker("pending", owner);
  const sent = deviceValues();
  let result: Awaited<ReturnType<PreferenceSaver>>;
  try {
    result = await save(sent);
  } catch {
    return; // offline: stays pending, sent again on the next page load
  }
  if (!result.ok) return;
  if (!result.saved) {
    // Someone else connected on this browser meanwhile: their saver and marker stay.
    if (!connected()) return;
    // No customer profile (staff or admin account): device-only from here on.
    saver = null;
    writeKey(STORAGE_KEYS.sync, null);
    return;
  }
  // The same for a save that worked: the marker is now about the other person's profile, and may hold a change of theirs.
  if (!connected()) return;
  const now = deviceValues();
  // A newer change made while this one was in flight has its own save; only that one may mark "synced".
  if (now.reduceMotion === sent.reduceMotion && now.soundOn === sent.soundOn) {
    writeMarker("synced", owner);
  }
}

function changed(): Promise<void> {
  notify();
  if (saver) return push();
  // No profile connected right now. A device that follows a profile (marker set) may simply not have heard
  // from the server yet, or the profile could not be read: keep the change as "pending", so the next load
  // sends it instead of taking the profile's older value back. Signed out, the marker is already clear.
  const { sync, owner } = readMarker();
  if (sync) writeMarker("pending", owner);
  return Promise.resolve();
}

/**
 * Another account signed in from another tab since this page was opened (P5-14). The stored values are theirs now, and
 * their next change would save ours to their profile: a change here stays on this page.
 */
function someoneElsesDevice(): boolean {
  const { owner } = readMarker();
  return saver !== null && owner !== null && owner !== saver.owner;
}

export function setMotionPreference(pref: MotionPreference): Promise<void> {
  if (someoneElsesDevice()) {
    memoryMotion = pref;
    applyMotionPreference(pref);
    notify();
    return Promise.resolve();
  }
  storeMotion(pref);
  return changed();
}

export function setSoundPreference(on: boolean): Promise<void> {
  if (someoneElsesDevice()) {
    memorySound = on;
    notify();
    return Promise.resolve();
  }
  storeSound(on);
  return changed();
}

/** Another tab changed the choices: forget what this page remembers, apply them and tell the hooks. */
export function reread(): void {
  memoryMotion = null;
  memorySound = null;
  applyMotionPreference();
  notify();
}

/* ---- hooks ---- */

function subscribe(onChange: () => void): () => void {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  listeners.add(onChange);
  return () => {
    mql.removeEventListener("change", onChange);
    listeners.delete(onChange);
  };
}

/**
 * `pref` is the user's choice, `reduced` the result (true → animations show their end state, ≤ 150 ms fades
 * only). Server render and the first client render assume "system" and reduced, then follow the device.
 */
export function useMotionPreference(): {
  pref: MotionPreference;
  reduced: boolean;
  setPref: (pref: MotionPreference) => void;
} {
  const pref = useSyncExternalStore(subscribe, readMotionPreference, () => "system" as const);
  const reduced = useSyncExternalStore(subscribe, isReducedMotion, () => true);
  return { pref, reduced, setPref: setMotionPref };
}

/** `on` is false on the server and the first client render (nothing plays before hydration anyway). */
export function useSoundPreference(): { on: boolean; setOn: (on: boolean) => void } {
  const on = useSyncExternalStore(subscribe, readSoundPreference, () => false);
  return { on, setOn: setSoundOn };
}

// Stable identities for the hooks; a failed save is kept as "pending", never thrown at the UI.
const setMotionPref = (pref: MotionPreference): void => {
  void setMotionPreference(pref);
};
const setSoundOn = (on: boolean): void => {
  void setSoundPreference(on);
};

/** Test helper: forget in-memory state between tests. */
export function resetPreferencesForTest(): void {
  saver = null;
  memoryMotion = null;
  memorySound = null;
  listeners.clear();
}
