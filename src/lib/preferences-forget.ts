import { notify, readMarker, storeMotion, storeSound, STORAGE_KEYS, writeKey } from "./preferences";

/**
 * Sounds and "Reduce animations" when the account goes (P5-14). A device in step with a profile (the marker is set,
 * an unsent change included) holds that person's choices: they go, and the device is back to following its own
 * system setting with sounds on. Choices no profile holds (made signed out, or by staff) are the device's and stay.
 */
export function forgetAccountPreferences(): void {
  if (readMarker().sync === null) return;
  writeKey(STORAGE_KEYS.sync, null);
  storeMotion("system");
  storeSound(null);
  notify();
}
