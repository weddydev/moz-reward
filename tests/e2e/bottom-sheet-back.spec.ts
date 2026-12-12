import { expect, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Locator, Page } from "@playwright/test";

/**
 * P4-04 plan §9 (FOLLOWUPS `[P4 brief]`, the P3 close review LOW): Back closes every customer BottomSheet the way it
 * closes the review sheet (review-sheet.spec.ts), and stays on the page. Closing a sheet any other way takes its entry
 * back off, so the next Back leaves the page at once (never a Back that does nothing). Phone size: the sheets.
 */

const SHOP = "Back Sheet Café";
const unique = (): string => Math.random().toString(36).slice(2, 8);
const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

async function seedShop(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name: SHOP, details: true, programme: "sample", ...data },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/**
 * The page at `url`, reached from `/me` (so a Back that leaves lands there): Back closes the open sheet and the address
 * stays; opened again and closed by ✕, one Back goes to `/me`.
 */
async function backCloses(
  page: Page,
  url: string,
  open: () => Promise<void>,
  sheet: Locator,
): Promise<void> {
  await page.goto("/me");
  await hydrated(page);
  await page.goto(url);
  await hydrated(page);
  const here = page.url();

  await open();
  await expect(sheet).toBeVisible();
  await page.goBack();
  await expect(sheet).toBeHidden();
  expect(page.url()).toBe(here);

  await open();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(sheet).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/me$/);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
});

test("[P4-04] Back closes the report sheet and the block sheet on a listing", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Nadia Ali",
      listings: [{ title: `Chair ${unique()}`, pricePence: 1_000, category: "home" }],
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  const { ids } = (await res.json()) as { ids: string[] };
  await signInAs("customer");
  const url = `/market/${ids[0] ?? ""}`;
  await backCloses(
    page,
    url,
    () => page.getByTestId("market-report").click(),
    page.getByRole("dialog", { name: "Report this listing" }),
  );
  await backCloses(
    page,
    url,
    () => page.getByTestId("market-block").click(),
    page.getByRole("dialog", { name: "Block Nadia A.?" }),
  );
});

test("[P4-04] Back closes the join sheet on a shop's landing", async ({ page, signInAs }) => {
  await signInAs("customer");
  const { shopCode } = await seedShop(page.request, {});
  await backCloses(
    page,
    `/s/${shopCode}`,
    () => page.getByTestId("landing-collect").click(),
    page.getByRole("dialog", { name: `Join ${SHOP}` }),
  );
});

test("[P4-04] Back closes the leave sheet and a receipt's sheet on the shop page", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, {
    memberUserId: me.userId,
    member: { purchaseCount: 3, progressGold: 100 },
    visits: 1,
    celebrate: false,
  });
  await backCloses(
    page,
    `/shops/${shopId}`,
    () => page.getByTestId("shop-leave").click(),
    page.getByRole("dialog", { name: `Leave ${SHOP}?` }),
  );
  await backCloses(
    page,
    `/shops/${shopId}`,
    () => page.getByTestId("shop-receipt-open").first().click(),
    page.getByRole("dialog", { name: "Receipt 1" }),
  );
});

test("[P4-04] Back closes the redeem sheet in the Gold Vault", async ({ page, signInAs }) => {
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, {
    memberUserId: me.userId,
    member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2 },
    visits: 1,
    celebrate: false,
  });
  await backCloses(
    page,
    `/vault/${shopId}`,
    () =>
      page
        .getByTestId("vault-rewards")
        .getByTestId("reward-ready")
        .first()
        .getByTestId("reward-redeem")
        .click(),
    page.getByRole("dialog", { name: "Redeem your reward" }),
  );
});

test("[P4-04] Back closes My listings' delete sheet", async ({ page, signInAs }) => {
  const me = await signInAs("customer");
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Test customer",
      sellerUserId: me.userId,
      listings: [{ title: `Shelf ${unique()}`, pricePence: 900, category: "home" }],
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  await backCloses(
    page,
    "/market/mine",
    () => page.getByTestId("my-listing-delete").first().click(),
    page.getByRole("dialog", { name: "Delete this listing?" }),
  );
});
