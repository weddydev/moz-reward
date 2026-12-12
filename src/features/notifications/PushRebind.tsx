"use client";

import { useEffect } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";

/**
 * On each signed-in page load (the layout mounts once per document): ties this browser's push subscription to the
 * current session again and replaces one made with an older key (P3-07, MUSTs 1 and 7). Never asks for permission.
 * The push code is fetched after hydration, so it isn't in every portal page's initial JS (P3-14, Lighthouse).
 */
export function PushRebind(): null {
  useEffect(() => {
    // A failed chunk fetch (offline) is no error: the next page load tries again. Anything else is reported.
    import("./push-client").then(({ rebindPush }) => rebindPush()).catch(reportUnlessChunkLoad);
  }, []);
  return null;
}
