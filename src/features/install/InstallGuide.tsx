"use client";

import { useEffect } from "react";
import { networkErrorMessage } from "@/features/auth/network";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { lazyModule, useLazyModule } from "@/lib/lazy-module";
import { closeGuide, useInstall } from "./store";

const loadSheet = lazyModule(() => import("./InstallGuideSheet"));

/** Whether the guide a tap asked for can be shown: its code is here, or arrives (the same fetch as the guide's own). */
export const guideArrives = (): Promise<boolean> =>
  loadSheet().then(
    () => true,
    () => false,
  );

/**
 * The iPhone guide (`InstallGuideSheet`), its code fetched only by a browser that shows it: as soon as the page is
 * up on an iPhone or iPad in Safari, so it is there before the tap, and never elsewhere (P5-14). One per page, outside
 * the header and the rail, so turning the phone (which swaps them) leaves it open. Without its code (offline, or a tab
 * older than the last deploy) the tap opens nothing: `onFail` gets the words to say, and the next tap tries again.
 */
export function InstallGuide({
  onFail,
}: {
  onFail: (message: string) => void;
}): React.JSX.Element | null {
  const { mode, guideOpen } = useInstall();
  useEffect(() => {
    if (mode === "ios-guide") loadSheet().catch(reportUnlessChunkLoad);
  }, [mode]);
  const sheet = useLazyModule(loadSheet, guideOpen, () => {
    closeGuide();
    onFail(networkErrorMessage());
  });
  return sheet ? <sheet.InstallGuideSheet open={guideOpen} /> : null;
}
