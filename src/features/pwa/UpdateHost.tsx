"use client";

import { useEffect } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { whenOnline } from "./when-online";

/** "Update available" in every portal (P5-02, PRODUCT §18); its code loads after the page. */
export function UpdateHost(): null {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    let stop: (() => void) | undefined;
    let gone = false;
    const cancel = whenOnline(() => {
      import("./update-prompt")
        .then((m) => {
          if (!gone) stop = m.startUpdatePrompt(navigator.serviceWorker);
        })
        .catch(reportUnlessChunkLoad);
    });
    return () => {
      gone = true;
      cancel();
      stop?.();
    };
  }, []);
  return null;
}
