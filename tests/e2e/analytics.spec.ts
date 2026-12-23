import { type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";

/**
 * P2-07 (production build): the shop's Analytics page. The owner sees the period's KPIs and daily charts (30 days by
 * default; 7 and 90 from the range tabs, kept in the URL), the top customers table with the member who visited,
 * and downloads the CSV: one row per day, aggregate columns only (no name). Staff see the same charts without the
 * top customers. A new shop shows the empty state with zeros, never NaN. Screenshots at 390, 320 and 1440
 * (.artifacts/screens/P2-07).
 */

const NAME = "Aisha Khan"; // makeCustomerProfile's default name

async function memberUserId(browser: Browser, baseURL: string): Promise<string> {
  const context = await newClientContext(browser, baseURL);
  try {
    const res = await context.request.post("/api/test/session", {
      data: { role: "customer" },
      headers: testApiHeaders(),
    });
    expect(res.status(), "test session").toBe(200);
    return ((await res.json()) as { userId: string }).userId;
  } finally {
    await context.close();
  }
}

async function seedShop(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<string> {
  const res = await request.post("/api/test/shop", {
    data: {
      name: "Brew & Bloom Café",
      details: true,
      programme: "sample",
      status: "active",
      ...data,
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { shopId: string }).shopId;
}

const kpi = (page: Page, key: string) => page.locator(`[data-kpi="${key}"]`);

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("[P2-07] Analytics", () => {
  // WebKit reports the CSV link that turns into a download as a failed request (KI-124); the download still
  // completes (asserted below). Only that request, only here.
  test.use({
    guardAllow: [
      /^requestfailed: GET \S+\/api\/shops\/[^/]+\/analytics\?range=\d+ (Frame load interrupted|Provisional navigation canceled\.)$/,
    ],
  });

  test("owner: KPIs and charts for 30/7/90 days, top customers, aggregates-only CSV", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
    browserName,
    isMobile,
  }) => {
    test.slow(browserName === "webkit" || isMobile, "CPU-rendered WebKit; phone screenshots");
    const member = await memberUserId(browser, baseURL ?? "");
    const shopId = await seedShop(page.request, { memberUserId: member, visits: 2 });
    await signInAs("owner", { shopId });

    await page.goto("/dashboard/analytics");
    await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
    await expect(page.getByTestId("analytics-board")).toHaveAttribute("data-range", "30");
    await expect(page.getByTestId("analytics-heading")).toContainText("Last 30 days:");
    await expect(kpi(page, "visits")).toHaveAttribute("data-value", "2");
    await expect(kpi(page, "repeat")).toHaveAttribute("data-value", "100%"); // one member, twice
    await expect(kpi(page, "joins")).toHaveAttribute("data-value", "1");
    await expect(kpi(page, "claims")).toHaveAttribute("data-value", "0");
    await expect(page.getByTestId("chart-visits").locator("[data-bar]")).toHaveCount(30);
    await expect(page.getByTestId("chart-visits").locator("[data-bar]").last()).toHaveAttribute(
      "data-value",
      "2",
    );
    // Empty charts say so in one line, never a tall empty plot (P2-A close design review M6): an empty card
    // shows only its message; an all-zero half beside a chart with data says "None in these 30 days."
    await expect(page.getByTestId("claims-card").getByTestId("chart-empty")).toBeVisible();
    await expect(page.getByTestId("chart-claims")).toHaveCount(0);
    await expect(page.getByTestId("chart-redeemed")).toHaveAttribute("data-empty", "");
    await expect(page.getByTestId("chart-redeemed")).toContainText("None in these 30 days.");
    await expect(page.getByTestId("analytics-empty")).toHaveCount(0);
    const top = page.getByTestId("top-customer");
    await expect(top).toHaveCount(1);
    await expect(top).toContainText(NAME);
    await expect(top.locator("td").nth(1)).toHaveText("2");
    await expect(page.locator("body")).not.toContainText("NaN");

    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await noHorizontalScroll(page);
      if (width === 1440) {
        // Offer claims, the fifth chart, is alone in its row: it spans the row like Top customers below it, never
        // a half-width card beside an empty column (P2 close design review D3).
        const claims = await page.getByTestId("claims-card").boundingBox();
        const topBox = await page.getByTestId("top-customers").boundingBox();
        expect(claims && topBox && Math.abs(claims.width - topBox.width)).toBeLessThanOrEqual(1);
      }
      await shoot(`analytics-30-${String(width)}`);
    }
    if (home) await page.setViewportSize(home);

    // The range tabs: 7 and 90 days, in the URL.
    await page.getByRole("tab", { name: "7 days" }).click();
    await expect(page).toHaveURL(/\/dashboard\/analytics\?range=7$/);
    await expect(page.getByTestId("analytics-board")).toHaveAttribute("data-range", "7");
    await expect(page.getByTestId("chart-visits").locator("[data-bar]")).toHaveCount(7);
    await page.getByRole("tab", { name: "90 days" }).click();
    await expect(page).toHaveURL(/\?range=90$/);
    await expect(page.getByTestId("chart-repeat").locator("[data-point]")).toHaveCount(90);
    await expect(page.getByTestId("analytics-heading")).toContainText("Last 90 days:");
    await noHorizontalScroll(page);
    await shoot("analytics-90-1440");

    // The CSV: the range's days, aggregate columns only.
    const link = page.getByTestId("analytics-csv");
    await expect(link).toHaveAttribute("href", `/api/shops/${shopId}/analytics?range=90`);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toMatch(/^moz-analytics-90-days-\d{4}-\d{2}-\d{2}\.csv$/);
    const res = await page.request.get(`/api/shops/${shopId}/analytics?range=7`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    const csv = new TextDecoder().decode(await res.body());
    const lines = csv.trimEnd().split("\r\n");
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe(
      "Date,Visits,Visitors,Returning visitors,Repeat rate %,Gold issued,Rewards redeemed,Offer claims,New members,Members who left,Total members",
    );
    expect(lines.at(-1)).toMatch(/^\d{4}-\d{2}-\d{2},2,1,1,100,\d+,0,0,1,0,1$/);
    expect(csv).not.toContain("Aisha");
    expect((await page.request.post(`/api/shops/${shopId}/analytics`)).status()).toBe(405);
  });

  test("staff: the same charts, no top customers; the CSV is theirs too", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const member = await memberUserId(browser, baseURL ?? "");
    const shopId = await seedShop(page.request, { memberUserId: member, visits: 1 });
    await signInAs("staff", { shopId });
    await page.goto("/dashboard/analytics?range=7");
    await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
    await expect(kpi(page, "visits")).toHaveAttribute("data-value", "1");
    await expect(page.getByTestId("chart-visits").locator("[data-bar]")).toHaveCount(7);
    await expect(page.getByTestId("top-customers")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(NAME);
    expect((await page.request.get(`/api/shops/${shopId}/analytics`)).status()).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    await shoot("analytics-staff-390");
  });

  test("a new shop: empty state, zeros, no NaN; an unknown range is 30 days", async ({
    page,
    signInAs,
    shoot,
  }) => {
    await signInAs("owner");
    await page.goto("/dashboard/analytics?range=365");
    await expect(page.getByTestId("analytics-board")).toHaveAttribute("data-range", "30");
    await expect(page.getByTestId("analytics-empty")).toBeVisible();
    await expect(kpi(page, "repeat")).toHaveAttribute("data-value", "0%");
    await expect(page.getByTestId("top-customer")).toHaveCount(0);
    await expect(page.getByTestId("top-customers")).toContainText("No visits in this period.");
    await expect(page.locator("body")).not.toContainText("NaN");
    await page.setViewportSize({ width: 320, height: 700 });
    await noHorizontalScroll(page);
    await shoot("analytics-empty-320");
  });
});
