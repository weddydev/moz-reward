import type { Page } from "@playwright/test";

/**
 * The key that reaches the next link. macOS WebKit's Tab skips links (Safari's "Press Tab to highlight each item" is
 * off); Option+Tab is that platform's key for them. Linux WebKit (CI) and Chromium tab to links (KI-258).
 */
export function linkTabKey(page: Page): "Tab" | "Alt+Tab" {
  const engine = page.context().browser()?.browserType().name();
  return engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
}
