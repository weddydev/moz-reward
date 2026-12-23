import { trackRsc } from "./support/rsc";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-01 step G (screens 9–10, the seller profile; journey 9's browse half) on the production build: the Market's grid,
 * search and categories, a listing page, an ended listing, the seller profile with Report and Block, and Me's
 * "Blocked sellers". Who may see which listing (expiry, blocks both ways, closed accounts, near me) is the integration
 * suite's (tests/integration/listing-reads.test.ts); the flag-off 404 and nav: tests/authz/market-routes.authz.test.ts.
 * The E2E server runs with the Market on (support/server-env.ts).
 */

type SeedListing = {
  title: string;
  pricePence: number;
  category: string;
  description?: string;
  status?: "active" | "sold";
  photos?: number;
  business?: { name: string; address: string };
};
type Seeded = { sellerUserId: string; sellerCode: string; ids: string[] };

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function seed(page: Page, sellerName: string, listings: SeedListing[]): Promise<Seeded> {
  const res = await page.request.post("/api/test/market-listings", {
    data: { sellerName, listings },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as Seeded;
}

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/**
 * KI-206: Playwright's pointer rests at the top left, over the customer rail, which opens on hover from 1024 px to
 * 220 px and covers the Market's left column. Park it at the top right, as a real pointer would be after a click there.
 */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

async function shootAll(page: Page, shoot: (n: string) => Promise<string>, name: string) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    // KI-206: a pointer left over the rail opens it over the page at 1440; park it and let the rail close
    // (its clip-path clips hit-testing too, so the page is under x = 150 again once it has).
    await parkPointer(page);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(document.elementFromPoint(150, 400)?.closest('[data-portal-nav="side"]')),
        ),
      )
      .toBe(false);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`);
  }
}

/** Distinct left edges of the grid's first cards: its column count at this width. */
async function columns(page: Page): Promise<number> {
  const xs = await page
    .getByTestId("listing-grid")
    .getByTestId("listing-card")
    .evaluateAll((cards) =>
      cards.slice(0, 8).map((c) => Math.round(c.getBoundingClientRect().left)),
    );
  return new Set(xs).size;
}

test("[P4-01] [J9] a visitor browses the Market: grid of 2 at 390 and 4 at 1440, search, categories", async ({
  page,
  shoot,
  browserName,
}) => {
  test.setTimeout(90_000);
  const tag = unique();
  await seed(page, "Aisha Khan", [
    { title: `Road bike 54 cm ${tag}`, pricePence: 12_000, category: "sports" },
    { title: `PlayStation 5 ${tag}`, pricePence: 32_000, category: "electronics" },
    { title: `3-seater sofa ${tag}`, pricePence: 0, category: "home" },
    { title: `Children's books ${tag}`, pricePence: 850, category: "books" },
    {
      title: `iPhone 15 ${tag}`,
      pricePence: 69_900,
      category: "mobiles",
      business: { name: `Camden Phones ${tag}`, address: "12 High Street, London NW1" },
    },
  ]);
  await page.goto("/market");
  await hydrated(page);
  await expect(page.getByRole("heading", { level: 1, name: "Market" })).toBeVisible();
  await expect(page.getByTestId("market-safety")).toContainText(
    "Meet in public. Never pay in advance.",
  );
  await expect(page.getByTestId("market-sell")).toHaveAttribute("href", /sign-in/);
  const sofa = page.getByTestId("listing-card").filter({ hasText: `3-seater sofa ${tag}` });
  await expect(sofa.getByTestId("listing-price")).toHaveText("Free");
  await expect(sofa.getByTestId("seller-type")).toHaveText("Private seller");
  const phone = page.getByTestId("listing-card").filter({ hasText: `iPhone 15 ${tag}` });
  await expect(phone.getByTestId("listing-price")).toHaveText("£699");
  await expect(phone.getByTestId("seller-type")).toHaveText("Business");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => columns(page)).toBe(2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => columns(page)).toBe(4);
  await shootAll(page, shoot, "market");
  await parkPointer(page);

  // No photo: the category's gold glyph, not a "broken image" (P4-A close D1).
  await expect(sofa.getByTestId("listing-nophoto").locator("svg.lucide-sofa")).toHaveCount(1);
  // Keyboard focus on a card draws its ring on the card, not clipped away inside it (P4-A close QA Q2).
  const sofaLink = sofa.getByRole("link", { name: `3-seater sofa ${tag}` });
  // macOS WebKit's Tab skips links (Safari's "Press Tab to highlight each item" off); Option+Tab is that platform's
  // key for them. Linux WebKit (CI) and Chromium tab to links (ui-states.spec AC3, KI-258).
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await sofaLink.focus();
  await page.keyboard.press(`Shift+${tab}`);
  await page.keyboard.press(tab);
  await expect(sofaLink).toBeFocused();
  await expect.poll(() => sofa.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");

  // Search (title or description), then a category keeps the search.
  const search = page.getByRole("searchbox", { name: "Search for items" });
  await search.fill(tag);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${tag}`));
  await expect(page.getByTestId("listing-card")).toHaveCount(5);
  await page
    .getByRole("navigation", { name: "Categories" })
    .getByRole("link", { name: "Sports and outdoors" })
    .click();
  await expect(page).toHaveURL(/[?&]c=sports/);
  await expect(page.getByTestId("listing-card")).toHaveCount(1);
  await expect(page.getByTestId("listing-card")).toContainText(`Road bike 54 cm ${tag}`);
  // Nothing matches: the empty state, never an error.
  await page.goto(`/market?q=nothing-${tag}-here`);
  await expect(page.getByTestId("market-empty")).toContainText("No listings match");
});

test("[P4-01] a listing page: price, details, seller card, safety tips, similar; ended and unknown listings", async ({
  page,
  shoot,
}) => {
  test.setTimeout(90_000);
  const tag = unique();
  const { ids, sellerCode } = await seed(page, "Aisha Khan Begum", [
    {
      title: `Road bike 54 cm ${tag}`,
      pricePence: 12_050,
      category: "sports",
      description: `Well kept, new tyres.\n<script>alert("x")</script> stays text ${tag}`,
    },
    { title: `Helmet ${tag}`, pricePence: 2_500, category: "sports" },
    { title: `Sold lamp ${tag}`, pricePence: 1_000, category: "home", status: "sold" },
  ]);
  const [bike, helmet, sold] = ids;
  await page.goto(`/market/${bike ?? ""}`);
  await hydrated(page);
  await expect(
    page.getByRole("heading", { level: 1, name: `Road bike 54 cm ${tag}` }),
  ).toBeVisible();
  await expect(page.getByTestId("listing-detail-price")).toHaveText("£120.50");
  await expect(page.getByTestId("listing-category")).toHaveText("Sports and outdoors");
  await expect(page.getByTestId("listing-description")).toContainText(
    '<script>alert("x")</script>',
  );
  // First name + initial only; never the surname.
  await expect(page.getByTestId("seller-name")).toHaveText("Aisha K.");
  await expect(page.locator("main")).not.toContainText("Begum");
  await expect(page.getByTestId("listing-safety")).toContainText("Never pay in advance");
  await expect(
    page
      .getByTestId("listing-similar")
      .getByTestId("listing-card")
      .filter({ hasText: `Helmet ${tag}` }),
  ).toBeVisible();
  // A visitor is asked to sign in before reporting or blocking.
  await expect(page.getByTestId("seller-actions")).toContainText("Sign in to report or block");
  await shootAll(page, shoot, "listing");

  // The seller card opens the profile.
  await page.getByRole("link", { name: /^Aisha K\..*View profile$/ }).click();
  await expect(page).toHaveURL(new RegExp(`/market/sellers/${sellerCode}$`));
  await expect(page.getByTestId("seller-listings").getByTestId("listing-card")).toHaveCount(2);
  expect(helmet).toBeTruthy();

  await page.goto(`/market/${sold ?? ""}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "This listing has ended" }),
  ).toBeVisible();
  await expect(page.locator("main")).not.toContainText(`Sold lamp ${tag}`);
  await page.goto("/market/0199d3e0-0000-7000-8000-00000000dead");
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
  await page.goto("/market/sellers/zzzzzzzzzzzz");
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
});

test("[P4-01] seller profile: Report and Block; the blocked seller's listings leave the Market; Me unblocks", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const tag = unique();
  const { ids, sellerCode } = await seed(page, "Bilal Rahman", [
    { title: `Desk lamp ${tag}`, pricePence: 1_500, category: "home" },
  ]);
  const [lamp] = ids;
  await signInAs("customer");
  await page.goto(`/market/sellers/${sellerCode}`);
  await hydrated(page);
  await expect(page.getByTestId("seller-name")).toHaveText("Bilal R.");
  await shootAll(page, shoot, "seller");

  // Report opens P4-04's report form (its flow: moderation.spec.ts); Block is its own button.
  await page.getByTestId("market-report").click();
  const report = page.getByRole("dialog", { name: "Report this seller" });
  await expect(report.getByTestId("report-form")).toBeVisible();
  await shoot("report-sheet");
  await report.getByRole("button", { name: "Close", exact: true }).click();
  await expect(report).toBeHidden();
  await page.getByTestId("market-block").click();
  const confirm = page.getByRole("dialog", { name: "Block Bilal R.?" });
  await expect(confirm).toContainText("unblock them from Me");
  await confirm.getByTestId("market-block-confirm").click();
  await expect(page).toHaveURL(/\/market$/);
  await expect(page.getByText("Bilal R. is blocked.").first()).toBeVisible();

  // Gone for the blocker: the feed, a search, the listing page and the profile.
  await page.goto(`/market?q=${tag}`);
  await expect(page.getByTestId("market-empty")).toBeVisible();
  await page.goto(`/market/${lamp ?? ""}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
  await page.goto(`/market/sellers/${sellerCode}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();

  // Me lists the block (first name + initial and the date) and unblocks.
  await page.goto("/me");
  await hydrated(page);
  const card = page.getByTestId("me-blocked-sellers");
  const row = card.getByTestId("me-blocked-seller").filter({ hasText: "Bilal R." });
  await expect(row).toContainText(/Blocked \d{1,2} [A-Z][a-z]{2} \d{4}/);
  await card.scrollIntoViewIfNeeded();
  await shootAll(page, shoot, "me-blocked");
  // Unblock refreshes the page: wait for that before leaving it (WebKit logs a cut-off RSC fetch).
  const rsc = trackRsc(page);
  const before = rsc.mark();
  await row.getByTestId("me-unblock").click();
  await expect(card.getByRole("status")).toContainText("Bilal R. is unblocked.");
  await rsc.refreshed(before);
  await page.goto(`/market?q=${tag}`);
  await expect(
    page.getByTestId("listing-card").filter({ hasText: `Desk lamp ${tag}` }),
  ).toBeVisible();
});

test("[P5-14] a listing's photos: each a slide with its place, stepped by the thumbnails", async ({
  page,
  shoot,
}) => {
  test.slow(); // a full-page shot at each width: 32-35 s on a busy laptop (gate of 23 Dec)
  const tag = unique();
  const { ids } = await seed(page, "Leo Hart", [
    { title: `Desk lamp ${tag}`, pricePence: 1500, category: "home", photos: 3 },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/market/${ids[0] ?? ""}`);
  await hydrated(page);
  const gallery = page.getByRole("group", { name: `Photos of Desk lamp ${tag}` });
  const slides = gallery.getByRole("group");
  await expect(slides).toHaveCount(3);
  await expect(slides.nth(2)).toHaveAccessibleName("Photo 3 of 3");
  await expect
    .poll(() =>
      slides
        .nth(0)
        .locator("img")
        .evaluate((i: HTMLImageElement) => i.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(page.getByTestId("seller-card").getByRole("link")).toHaveAccessibleName(
    /^Leo H\. .*View profile$/,
  );
  await page.getByRole("button", { name: "Show photo 2" }).click();
  await expect(slides.nth(1)).toBeInViewport({ ratio: 0.9 });
  await expect(page.locator(".m-listing-count")).toHaveText("2 / 3");
  await page.getByRole("button", { name: "Show photo 1" }).click();
  await expect(slides.nth(0)).toBeInViewport({ ratio: 0.9 });
  await shootAll(page, shoot, "listing-photos");
});
