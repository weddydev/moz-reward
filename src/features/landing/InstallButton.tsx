"use client";

import { Download, Share, SquarePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { type InstallMode, installMode } from "@/lib/install-mode";
import { isIosDevice } from "@/lib/push-support";

/** Chrome's install prompt event (not in the DOM typings). */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

/**
 * fix-qa-1212 Visitor 4: "Install the app" on the shop page. On Android and desktop Chrome/Edge it opens the
 * browser's own install prompt (`beforeinstallprompt`, kept from when the browser offers it); on iPhone/iPad Safari,
 * which has no install API, it opens a sheet with the Share → Add to Home Screen steps. Hidden once installed and on
 * browsers that can't install. Rendered after hydration only (the server can't know the browser).
 */
export function InstallButton(): React.JSX.Element | null {
  const [mode, setMode] = useState<InstallMode>("hidden");
  const [guideOpen, setGuideOpen] = useState(false);
  const prompt = useRef<InstallPromptEvent | null>(null);

  useEffect(() => {
    const refresh = (): void => {
      setMode(
        installMode({
          standalone: standalone(),
          ios: isIosDevice(navigator),
          promptReady: prompt.current !== null,
        }),
      );
    };
    const onPrompt = (e: Event): void => {
      // Keep the browser's mini-infobar from showing; the button offers the same prompt on a tap.
      e.preventDefault();
      prompt.current = e as InstallPromptEvent;
      refresh();
    };
    const onInstalled = (): void => {
      prompt.current = null;
      setMode("hidden");
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    refresh();
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (mode === "hidden") return null;

  const install = async (): Promise<void> => {
    if (mode === "ios-guide") {
      setGuideOpen(true);
      return;
    }
    const event = prompt.current;
    if (!event) return;
    // A prompt can be shown once: whatever the answer, it's spent (the browser offers a new one later).
    prompt.current = null;
    await event.prompt();
    await event.userChoice;
    setMode("hidden");
  };

  return (
    <Card className="flex flex-1 items-center gap-4 p-5" data-testid="landing-install">
      <span className="bg-champagne text-gold-deep flex size-12 shrink-0 items-center justify-center rounded-full">
        <Icon icon={Download} size={24} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 className="text-h3">Get the app</h2>
        <p className="text-small text-ink-2">
          Your gold and offers one tap away, from your home screen.
        </p>
      </div>
      <Button
        variant="orbit"
        size={46}
        onClick={() => void install()}
        data-testid="landing-install-button"
        data-mode={mode}
      >
        Install now
      </Button>
      <BottomSheet
        open={guideOpen}
        onClose={() => {
          setGuideOpen(false);
        }}
        title="Add Moz Rewards to your home screen"
        description="Safari installs web apps from its Share menu."
      >
        <ol className="text-body flex flex-col gap-4" data-testid="install-ios-steps">
          <li className="flex items-center gap-3">
            <Icon icon={Share} size={20} className="text-gold-deep shrink-0" />
            <span>
              Tap <strong>Share</strong> in Safari&apos;s toolbar.
            </span>
          </li>
          <li className="flex items-center gap-3">
            <Icon icon={SquarePlus} size={20} className="text-gold-deep shrink-0" />
            <span>
              Scroll down and tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.
            </span>
          </li>
        </ol>
      </BottomSheet>
    </Card>
  );
}
