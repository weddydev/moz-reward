"use client";

import { Download } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { cx } from "@/lib/cx";
import { startInstall, useInstall } from "./store";
import "./install.css";

/**
 * "Install" on every customer screen until the app is installed (P5-03, PRODUCT §18): a pill in the phone header, an
 * item of the rail from 768px. In the rail it makes way on a phone held sideways, where the rail's own controls
 * already need the height (Me's row stays).
 */
export function InstallChip({
  place,
  className,
}: {
  place: "header" | "rail";
  className?: string;
}): React.JSX.Element | null {
  const { chip, mode } = useInstall();
  if (!chip) return null;
  const rail = place === "rail";
  return (
    <button
      type="button"
      aria-label="Install app"
      aria-haspopup={mode === "ios-guide" ? "dialog" : undefined}
      data-testid="install-chip"
      data-mode={mode}
      onClick={() => void startInstall()}
      className={cx(
        "install-chip pressable touch-manipulation",
        rail
          ? "[@media(height<560px)]:hidden"
          : "bg-champagne text-ink rounded-pill text-small inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 px-3 font-semibold",
        className,
      )}
    >
      <Icon icon={Download} size={rail ? 20 : 18} className="text-gold-deep" />
      <span className={rail ? "rail-label" : undefined}>{rail ? "Install app" : "Install"}</span>
    </button>
  );
}
