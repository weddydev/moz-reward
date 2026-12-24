"use client";

import { useEffect } from "react";
import { whenOnline } from "@/features/pwa/when-online";
import { rememberFocus } from "@/lib/focus-place";
import { loadWithOneRetry } from "@/lib/lazy-module";
import { type AccountState, applyMotionPreference } from "@/lib/preferences";
import { armSound } from "@/lib/sound";

/**
 * Keeps the per-device preferences applied after hydration (the inline pre-paint script in the root layout
 * did the first paint), then fetches `after-hydration.ts`: it follows other tabs and the system setting, reconciles
 * the device with the signed-in customer's profile (`account` comes from the server on every full load and on
 * `router.refresh()` after sign-in / sign-out) and starts the accessibility watchers.
 * Also marks `<html data-hydrated>` so tests can wait for hydration instead of guessing (the E2E axe guard:
 * controls enabled at hydration fade in, and a scan mid-fade reads blended colours).
 */
export function ApplyPreferences({ account }: { account: AccountState }): null {
  useEffect(() => {
    applyMotionPreference();
    rememberFocus(); // for the watchers, which may arrive after the first control was pressed (P5-14)
    document.documentElement.dataset.hydrated = "true";
    armSound(); // audio unlocks inside the first tap or key press, never before (DESIGN §9)
  }, []);

  // By value: the same answer on a later refresh connects nothing again.
  const answer = JSON.stringify(account);
  useEffect(() => {
    let stopLoad = (): void => undefined;
    // Never asked for offline (KI-369): the page works without, and gets it when the connection is back. A failed
    // load (the connection went meanwhile, or a deploy removed the chunk: KI-384) is reported and tried once more.
    const stopWait = whenOnline(() => {
      stopLoad = loadWithOneRetry(
        () => import("./after-hydration"),
        (m) => {
          m.connect(JSON.parse(answer) as AccountState);
        },
        "after-hydration",
      );
    });
    return () => {
      stopWait();
      stopLoad();
    };
  }, [answer]);

  return null;
}
