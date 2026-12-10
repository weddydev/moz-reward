import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-12 on the production build (plan docs/phases/P2-12-plan.md §4, §7 E2E): admin support finds a shop on the Shops
 * list by its code, opens it, suspends it with a reason; the shop's owner sees the shop suspended; support restores
 * it. Then view as shop: each dashboard page read-only under its banner (no control in the page on), and Exit back to
 * the shop's admin page. Screenshots of the list, the shop page and the view-as banner at 320 and 1440
 * (.artifacts/screens/P2-12). The owner's email and every server-side refusal: tests/integration/admin-shops.test.ts
 * and view-as.test.ts (E2E runs no worker).
 */

const REASON = "Owner asked us to pause the shop during a refit.";
/** The shop dashboard's pages an owner opens (the view sees what the owner sees). */
const SHOP_PAGES = [
  "/dashboard",
  "/dashboard/requests",
  "/dashboard/customers",
  "/dashboard/loyalty",
  "/dashboard/offers",
  "/dashboard/announcements",
  "/dashboard/analytics",
  "/dashboard/staff",
  "/dashboard/kit",
  "/dashboard/feedback",
  "/dashboard/suggestions",
  "/dashboard/settings",
];

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  opts?: { fullPage?: boolean },
): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = page.viewportSize();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, opts);
  }
  if (before) await page.setViewportSize(before);
}

/** Opens the shop from the Shops list by searching its code; returns its admin page path. */
async function openShop(page: Page, shopCode: string): Promise<string> {
  await page.goto("/admin/shops");
  await expect(page.getByRole("heading", { level: 1, name: "Shops" })).toBeVisible();
  await page.getByTestId("shops-search").fill(shopCode);
  await page.getByTestId("shops-apply").click();
  await expect(page).toHaveURL(new RegExp(`[?&]q=${shopCode}`));
  await expect(page.getByTestId("shop-row")).toHaveCount(1);
  // The search reloads the page: its list streams in hidden and is revealed late on WebKit (KI-322), and the server's
  // phone cards stay inert until the desktop table replaces them (KI-321), so the click waits for the live link.
  const link = page.getByTestId("shop-link").first();
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();
  await expect(page).toHaveURL(/\/admin\/shops\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname;
}

test.describe("[P2-12] admin shops", () => {
  test("support suspends a shop with a reason → the owner sees it suspended → support restores it", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    const shopId = owner.shopId ?? "";

    await signInAs("admin_support");
    const path = await openShop(page, shopCode);
    await expect(page.getByTestId("shop-status")).toHaveText("Active");
    await expect(page.getByTestId("shop-staff-row")).toHaveCount(1);
    // Support doesn't see the money, and can't close.
    await expect(page.getByTestId("shop-billing")).toHaveCount(0);
    await expect(page.getByTestId("shop-close")).toHaveCount(0);

    await page.getByTestId("shop-suspend").click();
    const confirm = page.getByTestId("suspend-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("suspend-reason").fill("Too short");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("suspend-reason").fill(REASON);
    await confirm.click();
    await expect(page.getByTestId("shop-status")).toHaveText("Suspended");
    await expect(page.getByTestId("shop-suspension-row")).toContainText(REASON);
    await expect(page.getByTestId("shop-suspend")).toHaveCount(0);

    // The list filters by status (the suspended shop is there; the code search narrows it to one row).
    await page.goto(`/admin/shops?status=suspended&q=${shopCode}`);
    await expect(page.getByTestId("shop-row")).toHaveCount(1);
    await page.goto(`/admin/shops?status=closed&q=${shopCode}`);
    await expect(page.getByTestId("shops-empty")).toContainText("No shops match");

    await signInAs("owner", { shopId });
    await page.goto("/dashboard");
    await expect(page.locator('[data-plan-status="suspended"]').first()).toBeAttached();

    await signInAs("admin_support");
    await page.goto(path);
    await page.getByTestId("shop-restore").click();
    await page.getByTestId("restore-reason").fill("Refit finished; the owner is ready again.");
    await page.getByTestId("restore-confirm").click();
    await expect(page.getByTestId("shop-status")).toHaveText("Active");
    await expect(page.getByTestId("shop-suspension-row")).toContainText("Restored: Refit finished");

    await page.goto(`/admin/shops?q=${shopCode}`);
    await shootWidths(page, shoot, "shops-list");
    await page.goto(path);
    await shootWidths(page, shoot, "shop-detail");
  });

  test("view as shop: every dashboard page read-only under the banner, Exit back to the shop page", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("owner");
    const support = await signInAs("admin_support");
    const path = await openShop(page, owner.shopCode ?? "");
    const pageViews = async (): Promise<number> => {
      const res = await page.request.post("/api/test/audit-count", {
        data: { action: "view_as.page", actorId: support.userId },
        headers: testApiHeaders(),
      });
      expect(res.status(), "audit-count").toBe(200);
      return ((await res.json()) as { count: number }).count;
    };
    // A `goto` while the page before is still fetching its chunks cancels them, and WebKit raises that as a
    // ChunkLoadError (KI-52; the view-as start and Exit are full loads): let each page settle before the next.
    const settled = (): Promise<void> => page.waitForLoadState("networkidle");

    await page.getByTestId("view-as-start").click();
    await expect(page).toHaveURL(/\/dashboard$/);
    const banner = page.getByTestId("view-as-banner");
    await expect(banner).toBeVisible();
    // One page view, one audit row: the layout and the page share it (review SR-L2).
    const before = await pageViews();
    await settled();
    await page.goto("/dashboard/customers");
    await expect(banner).toBeVisible();
    expect(await pageViews()).toBe(before + 1);
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner).toContainText("as admin · read-only · ends");
    await expect(banner).toContainText("Changes are turned off while you view this shop.");

    // Every shop page opens read-only: no control in the page is on (the banner's Exit and the header sit outside).
    const enabled = page.locator("main :is(button, input, select, textarea):not(:disabled)");
    for (const path of SHOP_PAGES) {
      await page.goto(path);
      await expect(banner).toBeVisible();
      await expect(page.locator("main fieldset[data-view-as-locked]")).toHaveAttribute(
        "aria-describedby",
        "view-as-reason",
      );
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // A server error under the view would show the error state (and only sometimes log to the console).
      await expect(page.getByText("Something went wrong"), `an error on ${path}`).toHaveCount(0);
      await expect(enabled, `an enabled control on ${path}`).toHaveCount(0);
      await settled();
    }
    await page.goto("/dashboard/settings");
    await expect(page.locator("main button").first()).toBeDisabled();
    // The banner and the top of the page (Settings is very tall).
    await shootWidths(page, shoot, "view-as-banner", { fullPage: false });

    await banner.getByRole("button", { name: "Exit view" }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await settled();
    // The view is over: the dashboard is no longer the admin's to open.
    await page.goto("/dashboard");
    await expect(page.getByTestId("view-as-banner")).toHaveCount(0);
  });
});
