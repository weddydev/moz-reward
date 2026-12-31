"use client";

import { useEffect } from "react";
import { OFFLINE_SHELL_ATTR } from "@/features/member-card/offline-shell";
import { whenOnline } from "@/features/pwa/when-online";
import { rememberFocus } from "@/lib/focus-place";
import { loadWithOneRetry } from "@/lib/lazy-module";
import { type AccountState, applyMotionPreference } from "@/lib/preferences";
import { JS_ATTRIBUTE } from "@/lib/preferences-prepaint";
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
    // Again: after the error page (global-error.tsx) React makes a new <html>, and the head script doesn't run again.
    document.documentElement.setAttribute(JS_ATTRIBUTE, "");
    rememberFocus(); // for the watchers, which may arrive after the first control was pressed (P5-14)
    document.documentElement.dataset.hydrated = "true";
    armSound(); // audio unlocks inside the first tap or key press, never before (DESIGN §9)
  }, []);

  // By value: the same answer on a later refresh connects nothing again.
  const answer = JSON.stringify(account);
  useEffect(() => {
    // The offline shell is kept as fetched without cookies: its "none" says nothing about who is signed in, and
    // would clear that person's choices, an unsent one for good (P5-14). The next page's answer connects.
    const fromShell =
      answer === '"none"' && document.querySelector(`[${OFFLINE_SHELL_ATTR}]`) !== null;
    let stopLoad = (): void => undefined;
    // Never asked for offline (KI-369): the page works without, and gets it when the connection is back. A failed
    // load (the connection went meanwhile, or a deploy removed the chunk: KI-384) is reported and tried once more.
    const stopWait = whenOnline(() => {
      stopLoad = loadWithOneRetry(
        () => import("./after-hydration"),
        (m) => {
          if (!fromShell) m.connect(JSON.parse(answer) as AccountState);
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
