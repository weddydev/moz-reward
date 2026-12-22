import { DEMO_NOTICE_KEY } from "@/lib/demo-notice";
import { testApiHeaders } from "./test";
import type { Page } from "@playwright/test";

/**
 * Demo mode on for this page's own requests only (`x-test-flags: demo-mode` behind the test-API walls); the shared
 * E2E server keeps it off for every other spec. By default the demo notice counts as already seen on this device,
 * because DI-04's first-visit sheet would otherwise cover the page a spec drives (main CI 50960668716). The notice
 * itself is tested in `demo-notice.spec.ts`, which passes `{ noticeSeen: false }` or sets its own storage.
 */
export async function demoModeOn(
  page: Page,
  { noticeSeen = true }: { noticeSeen?: boolean } = {},
): Promise<void> {
  await page.setExtraHTTPHeaders({ ...testApiHeaders(), "x-test-flags": "demo-mode" });
  if (noticeSeen) {
    await page.addInitScript((key) => {
      try {
        window.localStorage.setItem(key, "1");
      } catch {
        // Storage blocked: the sheet then shows once per page load, as it does for a real visitor.
      }
    }, DEMO_NOTICE_KEY);
  }
}
