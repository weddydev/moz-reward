import path from "node:path";
import { type APIRequestContext, type Page } from "@playwright/test";
import { expect, test, testApiHeaders } from "./support/test";
import { expectScreen, isVisualProject, prepareVisual } from "./support/visual";

/**
 * P5-10: visual baselines of the 20 key screens (DESIGN §15) on mobile WebKit, mobile Chromium and desktop,
 * per OS (`-darwin` from the Mac, `-linux` from `pnpm e2e:linux`). Tagged @visual: left out of ordinary runs,
 * included with VISUAL=1 (`pnpm e2e:visual`, `pnpm gate:phase`). The harness (support/visual.ts) fixes the page
 * clock, holds SSE, emulates reduced motion, waits for fonts and images and disables animations; each test seeds
 * its data with fixed names (DESIGN §15 sample data) and masks what only the server's clock or a factory decides.
 */

const SHOP = "Brew & Bloom Café";

async function seedShop(
  request: APIRequestContext,
  body: { status: "active"; name: string; details?: boolean; cover?: boolean },
): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", { data: body, headers: testApiHeaders() });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/** Serves the seeded cover (`cover: true`) from the fixture; the app itself never serves that path. */
async function serveCover(page: Page): Promise<void> {
  await page.route("**/e2e-fixtures/shop-cover.jpg", (route) =>
    route.fulfill({
      path: path.join(__dirname, "fixtures", "shop-cover.jpg"),
      contentType: "image/jpeg",
    }),
  );
}

test.describe("[P5-10] key screen visual baselines", { tag: "@visual" }, () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!isVisualProject(testInfo.project.name), "baselines: iphone14, pixel7, desktop1440");
    await prepareVisual(page);
  });

  test("[P5-10] screen 1 shop landing looks as approved", async ({ page, request }) => {
    const { shopCode } = await seedShop(request, {
      status: "active",
      name: SHOP,
      details: true,
      cover: true,
    });
    await serveCover(page);
    // No `?src=`: the entry gate plays only for a scan, and the screen is the page under it.
    await page.goto(`/s/${shopCode}`);
    await expect(page.getByTestId("landing-name")).toHaveText(SHOP);
    await expectScreen(page, 1, {
      // Open/closed and today's row of the hours follow the server's clock, which E2E can't fix.
      mask: [page.getByTestId("landing-status"), page.getByTestId("landing-hours")],
    });
  });

  test("[P5-10] screen 2 sign in (from a shop's page) looks as approved", async ({
    page,
    request,
  }) => {
    const { shopCode } = await seedShop(request, { status: "active", name: SHOP });
    await page.goto(`/sign-in?returnTo=${encodeURIComponent(`/s/${shopCode}?join=1`)}`);
    await expect(page.getByTestId("shop-context")).toContainText(SHOP);
    await expectScreen(page, 2);
  });

  test("[P5-10] screen 14 shop registration looks as approved", async ({ page }) => {
    await page.goto("/join");
    await expect(page.getByTestId("join-card")).toBeVisible();
    await expectScreen(page, 14);
  });
});
