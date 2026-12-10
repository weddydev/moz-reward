"use client";

import { useLayoutEffect } from "react";
import { holdSoundBuild } from "@/lib/sound";

/**
 * Holds the sound's first AudioContext build (195–470 ms cold, KI-74) while it is mounted. Render it next to a
 * moment's `<Suspense>`, never inside: it commits with the fallback, so the hold is on before React's lazy reveal
 * leaves an idle gap (an idle build there was a 76 ms frame on CI's chromium repeat, 10 Dec). A layout effect, so
 * it is on from the commit, before any idle callback can run.
 */
export function HoldSoundBuild(): null {
  useLayoutEffect(() => holdSoundBuild(), []);
  return null;
}
