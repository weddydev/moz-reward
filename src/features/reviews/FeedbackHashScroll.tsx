"use client";

import { useEffect } from "react";

/**
 * Brings `#feedback-<id>` into view when the shop page arrives with that hash (C-206: the inbox's reply notice opens
 * it). The router scrolls to a hash only if the element exists when the page commits; the shop page streams in behind
 * its loading state, so the element can arrive later. Instant, never smooth (reduced motion and no scroll-jacking).
 */
export function FeedbackHashScroll(): null {
  useEffect(() => {
    const go = (): void => {
      const hash = window.location.hash;
      if (!/^#feedback-[0-9a-f-]{36}$/.test(hash)) return;
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
    };
    const frame = requestAnimationFrame(go);
    window.addEventListener("hashchange", go);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", go);
    };
  }, []);
  return null;
}
