/** The device's effect tier (`tier.ts` decides it). */
export type Tier = "full" | "lite";

export const LITE_CLASS = "lite";

/** The tier on `<html>` now (what the CSS and the FX engine use). */
export const currentTier = (): Tier =>
  typeof document !== "undefined" && document.documentElement.classList.contains(LITE_CLASS)
    ? "lite"
    : "full";
