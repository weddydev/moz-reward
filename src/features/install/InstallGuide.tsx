"use client";

import { useEffect } from "react";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";
import { lazyModule, useLazyModule } from "@/lib/lazy-module";
import { closeGuide, useInstall } from "./store";

const loadSheet = lazyModule(() => import("./InstallGuideSheet"));

/**
 * The iPhone guide (`InstallGuideSheet`), its code fetched only by a browser that shows it: as soon as the page is
 * up on an iPhone or iPad in Safari, so it is there before the tap, and never elsewhere (P5-14). One per page, outside
 * the header and the rail, so turning the phone (which swaps them) leaves it open. Without its code (offline) the tap
 * opens nothing and the next one tries again.
 */
export function InstallGuide(): React.JSX.Element | null {
  const { mode, guideOpen } = useInstall();
  useEffect(() => {
    if (mode === "ios-guide") loadSheet().catch(reportUnlessChunkLoad);
  }, [mode]);
  const sheet = useLazyModule(loadSheet, guideOpen, () => {
    closeGuide();
  });
  return sheet ? <sheet.InstallGuideSheet open={guideOpen} /> : null;
}
