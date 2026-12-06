"use client";

import { useEffect } from "react";
import { rebindPush } from "./push-client";

/**
 * On each signed-in page load (the layout mounts once per document): ties this browser's push subscription to the
 * current session again and replaces one made with an older key (P3-07, MUSTs 1 and 7). Never asks for permission.
 */
export function PushRebind(): null {
  useEffect(() => {
    void rebindPush();
  }, []);
  return null;
}
