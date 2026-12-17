import AxeBuilder from "@axe-core/playwright";
import { REPORT_REVIEW_HOURS } from "@/lib/moderation/policy";
import { AXE_TAGS, expect, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P4-05 on the production build: the marketplace's three legal drafts at `/legal/*` (COMPLIANCE §4, §8). Each opens
 * signed out with the "Draft — requires legal review" marker, has no serious/critical axe finding and no sideways
 * scroll at 320; an unknown slug is a 404. Every entry point links to them: the Market's footer (home, listing,
 * seller profile), the sell form's Rules box and the report sheet (both in a new tab, so nothing typed is lost).
 */

const PAGES = [
  { path: "/legal/marketplace-rules", heading: "Marketplace Rules" },
  { path: "/legal/prohibited-items", heading: "Prohibited items" },
  { path: "/legal/reporting-and-complaints", heading: "Reporting and complaints" },
] as const;

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/** KI-206: park the pointer off the customer rail (it opens on hover at ≥ 1024 px and covers the left column). */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function seedListing(
  page: Page,
  title: string,
): Promise<{ sellerCode: string; ids: string[] }> {
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Lena Hart",
      listings: [{ title, pricePence: 1_500, category: "home" }],
    },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as { sellerCode: string; ids: string[] };
}

/** A link answers 200 and its address is the right page. */
async function expectLinkTo(page: Page, link: Locator, path: string): Promise<void> {
  await expect(link).toHaveAttribute("href", path);
  const res = await page.request.get(path, { maxRedirects: 0 });
  expect(res.status(), path).toBe(200);
}

/** The Market footer on the current page: three links, each 200; `follow` is clicked and lands on its page. */
async function expectMarketFooter(page: Page, follow: (typeof PAGES)[number]): Promise<void> {
  const footer = page.getByTestId("market-policies");
  await expect(footer.getByRole("link")).toHaveText(PAGES.map((l) => l.heading));
  for (const l of PAGES)
    await expectLinkTo(page, footer.getByRole("link", { name: l.heading }), l.path);
  await parkPointer(page);
  await footer.getByRole("link", { name: follow.heading }).click();
  await expect(page).toHaveURL(follow.path);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(follow.heading);
}

/** A new-tab link: 200, `target=_blank`, and the tab it opens shows the page. */
async function expectNewTabLink(
  page: Page,
  link: Locator,
  to: (typeof PAGES)[number],
): Promise<void> {
  await expectLinkTo(page, link, to.path);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAccessibleName(/\(opens in a new tab\)$/);
  await parkPointer(page);
  const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  await tab.waitForLoadState();
  await expect(tab).toHaveURL(new RegExp(`${to.path}$`));
  await expect(tab.getByRole("heading", { level: 1 })).toHaveText(to.heading);
  await tab.close();
}

test("[P4-05] the three legal pages open signed out, marked as drafts, axe-clean and readable at 320", async ({
  page,
  shoot,
}) => {
  test.setTimeout(120_000);
  for (const { path, heading } of PAGES) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    await expect(page.getByTestId("legal-draft")).toHaveText("Draft — requires legal review");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => v.id),
      path,
    ).toEqual([]);
    const slug = path.slice("/legal/".length);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(0);
      await shoot(`legal-${slug}-${String(w)}`);
    }
  }
});

test("[P4-05] Reporting and complaints states the review timeframe from P4-04's constant, and the appeal steps", async ({
  page,
}) => {
  await page.goto("/legal/reporting-and-complaints");
  await expect(page.getByRole("main")).toContainText(
    `We review every report within ${String(REPORT_REVIEW_HOURS)} hours.`,
  );
  await expect(page.getByRole("heading", { name: "How to appeal" })).toBeVisible();
  // Prohibited items has a heading per COMPLIANCE §4 group (the full list is the unit test's).
  await page.goto("/legal/prohibited-items");
  await expect(page.getByRole("heading", { level: 2, name: "Live animals" })).toBeVisible();
});

test("[P4-05] an unknown legal page is the 404 page", async ({ page }) => {
  const res = await page.goto("/legal/unknown");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("We can't find that page");
  expect((await page.request.get("/legal/__proto__")).status()).toBe(404);
});

test("[P4-05] the Market, a listing and a seller profile carry the policy links in their footer", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = unique();
  const { sellerCode, ids } = await seedListing(page, `Desk lamp ${tag}`);
  await page.goto("/market");
  await expectMarketFooter(page, PAGES[0]);
  await page.goto(`/market/${ids[0] ?? ""}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Desk lamp ${tag}`);
  await expectMarketFooter(page, PAGES[1]);
  await page.goto(`/market/sellers/${sellerCode}`);
  await expectMarketFooter(page, PAGES[2]);
});

test("[P4-05] the sell form's Rules box and the report sheet link to the pages in a new tab", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const customer = await signInAs("customer");
  const adult = await page.request.post("/api/test/market-adult", {
    data: { userId: customer.userId },
    headers: testApiHeaders(),
  });
  expect(adult.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/market/sell");
  await hydrated(page);
  const rules = page.getByTestId("sell-rules");
  await expect(rules).toBeVisible();
  await expect(rules).toHaveAccessibleDescription(/Read the Marketplace Rules/);
  await expectNewTabLink(page, page.getByTestId("sell-rules-link"), PAGES[0]);
  await expectNewTabLink(page, page.getByTestId("sell-prohibited-link"), PAGES[1]);
  await page.getByTestId("sell-rules-link").scrollIntoViewIfNeeded();
  await shoot("sell-rules-links", { fullPage: false });

  const { ids } = await seedListing(page, `Bike pump ${unique()}`);
  await page.goto(`/market/${ids[0] ?? ""}`);
  await hydrated(page);
  await page.getByTestId("market-report").click();
  const sheet = page.getByRole("dialog", { name: "Report this listing" });
  await expect(sheet.getByTestId("report-form")).toBeVisible();
  await expectNewTabLink(page, sheet.getByTestId("report-policy"), PAGES[2]);
  // The sheet stayed open with the form: the new tab took nothing from it.
  await expect(sheet.getByTestId("report-form")).toBeVisible();
  await shoot("report-sheet-policy-link", { fullPage: false });
});

/** DR-02 (T-24): Marketplace on for the staging demo while its rules are drafts; every Market screen says so. */
async function expectDraftNotice(page: Page): Promise<void> {
  const notice = page.getByTestId("market-draft-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("This is a demo.");
  await expectLinkTo(
    page,
    notice.getByRole("link", { name: "Read the draft rules" }),
    PAGES[0].path,
  );
}

test("[DR-02] the Market, a listing, a seller profile, the sell page and My listings show the demo draft-rules notice", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const { sellerCode, ids } = await seedListing(page, `Tea set ${unique()}`);
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/market");
    await expectDraftNotice(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`market-draft-notice-${String(w)}`, { fullPage: false });
  }
  await page.goto(`/market/${ids[0] ?? ""}`);
  await expectDraftNotice(page);
  await page.goto(`/market/sellers/${sellerCode}`);
  await expectDraftNotice(page);
  const customer = await signInAs("customer");
  const adult = await page.request.post("/api/test/market-adult", {
    data: { userId: customer.userId },
    headers: testApiHeaders(),
  });
  expect(adult.ok()).toBe(true);
  await page.goto("/market/sell");
  await expectDraftNotice(page);
  await page.goto("/market/mine");
  await expectDraftNotice(page);
});
