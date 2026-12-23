"use client";

import { useEffect } from "react";
import { whenOnline } from "@/features/pwa/when-online";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";

/**
 * On each signed-in page load, whatever the page (`CardOwnerGuard` in the root layout mounts it once per document): ties this browser's push subscription to the
 * current session again and replaces one made with an older key (P3-07, MUSTs 1 and 7). Never asks for permission.
 * The push code is fetched after hydration, so it isn't in any page's initial JS (P3-14, Lighthouse).
 */
export function PushRebind(): null {
  useEffect(
    () =>
      whenOnline(() => {
        // A failed chunk fetch is no error: the next page load tries again. Anything else is reported.
        import("./push-client").then(({ rebindPush }) => rebindPush()).catch(reportUnlessChunkLoad);
      }),
    [],
  );
  return null;
}
