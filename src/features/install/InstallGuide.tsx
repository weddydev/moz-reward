"use client";

import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { IosSteps } from "./IosSteps";
import { closeGuide, useInstall } from "./store";
import "./install.css";

/**
 * How to add the app on iPhone and iPad (P5-03, PRODUCT §18): Safari has no install prompt, so the sheet shows the
 * taps. The steps come in 70 ms apart, then each picture in turn plays its tap once (expressive tier, install.css);
 * under reduced motion the finished pictures are simply there. One per page, outside the header and the rail, so
 * turning the phone (which swaps them) leaves it open.
 */
export function InstallGuide(): React.JSX.Element {
  const { guideOpen } = useInstall();
  return (
    <BottomSheet
      open={guideOpen}
      onClose={() => {
        closeGuide();
      }}
      historyBack
      title="Add Moz Rewards to your home screen"
      description="A few taps in Safari, and it opens like any other app."
      // "Not now" takes the chip that opened the sheet away.
      fallbackFocus={() => document.getElementById("main")}
      footer={
        <>
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            onClick={() => {
              closeGuide(true);
            }}
          >
            Not now
          </Button>
          <Button
            size={46}
            celebrate={false}
            onClick={() => {
              closeGuide();
            }}
          >
            Got it
          </Button>
        </>
      }
    >
      <IosSteps testId="install-ios-steps" />
    </BottomSheet>
  );
}
