"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Icon } from "@/components/ui/Icon";
import { guideArrives, InstallGuide } from "@/features/install/InstallGuide";
import { startInstall, useInstall } from "@/features/install/store";

/**
 * fix-qa-1212 Visitor 4: "Install the app" on the shop page; the app's one install flow since P5-03
 * (`src/features/install/`). Part of the page's content, so a dismissed header chip doesn't hide it; hidden once
 * installed and on browsers that can't install. Rendered after hydration only (the server can't know the browser).
 * This page has no toasts, so an iPhone guide that can't be fetched is said in the card, and the button celebrates
 * only a guide that arrived (P5-14).
 */
export function InstallButton(): React.JSX.Element | null {
  const { mode } = useInstall();
  const [failed, setFailed] = useState<string | null>(null);
  if (mode === "hidden") return null;
  const install = async (): Promise<boolean> => {
    setFailed(null);
    return (await startInstall()) && (mode !== "ios-guide" || (await guideArrives()));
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
        {failed === null ? null : (
          <p className="text-small text-danger" role="alert">
            {failed}
          </p>
        )}
      </div>
      <Button
        variant="orbit"
        size={46}
        onClick={install}
        data-testid="landing-install-button"
        data-mode={mode}
      >
        Install now
      </Button>
      <InstallGuide onFail={setFailed} />
    </Card>
  );
}
