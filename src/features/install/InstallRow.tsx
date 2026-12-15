"use client";

import { Download } from "lucide-react";
import { MENU_ROW, MenuRowBody } from "@/features/me/MenuRow";
import { cx } from "@/lib/cx";
import { startInstall, useInstall } from "./store";

/** Me's "Install app" (P5-03): the chip's flow, also while the chip is dismissed; nothing where it can't work. */
export function InstallRow(): React.JSX.Element | null {
  const { mode } = useInstall();
  if (mode === "hidden") return null;
  return (
    <button
      type="button"
      aria-haspopup={mode === "ios-guide" ? "dialog" : undefined}
      onClick={() => void startInstall()}
      className={cx(MENU_ROW, "w-full touch-manipulation text-left")}
      data-testid="me-install"
    >
      <MenuRowBody
        icon={Download}
        title="Install app"
        detail="Open Moz Rewards like any other app"
      />
    </button>
  );
}
