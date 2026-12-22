"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { detectBrowser, unblockSteps, type DetectedBrowser } from "./camera-permission";

interface CameraBlockedSheetProps {
  open: boolean;
  onTryAgain: () => void;
  onReload: () => void;
  onClose: () => void;
}

export function CameraBlockedSheet({
  open,
  onTryAgain,
  onReload,
  onClose,
}: CameraBlockedSheetProps): React.JSX.Element | null {
  const [browser] = useState<DetectedBrowser>(detectBrowser);
  const sheetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      sheetRef.current?.focus();
    } else if (triggerRef.current) {
      triggerRef.current.focus();
      triggerRef.current = null;
    }
  }, [open]);

  if (!open) return null;

  const steps = unblockSteps(browser);
  const isIos = browser === "ios-safari" || browser === "ios-app";

  return (
    <div
      ref={sheetRef}
      role="region"
      aria-label="Camera blocked"
      tabIndex={-1}
      className="bg-surface flex flex-col gap-3 rounded-md p-4"
      data-testid="camera-blocked-sheet"
    >
      <h3 className="text-h3">Your camera is blocked</h3>
      <p className="text-body">Allow the camera for Moz Rewards to scan QR codes.</p>
      <ol className="text-body list-decimal space-y-2 pl-6">
        {steps.map((step, i) => (
          <li key={i}>{step.instruction}</li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onTryAgain} data-testid="camera-try-again">
          Try again
        </Button>
        {isIos ? (
          <Button variant="orbit" onClick={onReload} data-testid="camera-reload">
            Reload and ask again
          </Button>
        ) : null}
        <Button variant="ghost" onClick={onClose} data-testid="camera-blocked-close">
          Close
        </Button>
      </div>
    </div>
  );
}
