"use client";

import { Crown, Share, SquarePlus } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { closeGuide, useInstall } from "./store";
import "./install.css";

function Step({
  n,
  picture,
  children,
}: {
  n: number;
  picture: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <li
      className="install-step flex items-center gap-4"
      style={{ "--step": n } as React.CSSProperties}
    >
      <span
        aria-hidden="true"
        className="bg-champagne text-gold-deep grid size-14 shrink-0 place-items-center rounded-md"
      >
        {picture}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  );
}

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
      <ol className="text-body flex flex-col gap-4" data-testid="install-ios-steps">
        <Step n={0} picture={<Icon icon={Share} size={24} className="install-share" />}>
          Tap <strong>Share</strong> in Safari&apos;s toolbar. Can&apos;t see it? Tap{" "}
          <strong>•••</strong> first.
        </Step>
        <Step n={1} picture={<Icon icon={SquarePlus} size={24} className="install-add" />}>
          Scroll down and tap <strong>Add to Home Screen</strong>.
        </Step>
        <Step
          n={2}
          picture={
            <span className="install-switch">
              <span className="install-switch-on" />
              <span className="install-switch-knob" />
            </span>
          }
        >
          Keep <strong>Open as Web App</strong> on if you see it, then tap <strong>Add</strong>.
        </Step>
        <Step n={3} picture={<Icon icon={Crown} size={24} className="install-icon" />}>
          Open <strong>Moz Rewards</strong> from your home screen.
        </Step>
      </ol>
    </BottomSheet>
  );
}
