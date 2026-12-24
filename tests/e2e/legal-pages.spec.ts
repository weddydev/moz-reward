import AxeBuilder from "@axe-core/playwright";
import { AXE_TAGS, expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P5-05 on the production build: the site's seven policy drafts (COMPLIANCE §8). Each opens signed out at
 * `/legal/<slug>` with the "Draft — requires legal review" marker, no serious/critical axe finding and no sideways
 * scroll at 320, and reads with JavaScript off; `/terms`, `/terms/shop` and `/privacy` serve three of them with the
 * short address as canonical. The entry points answer 200 and land on the pages: the shop landing footer (C-51),
 * `/join` in a new tab (C-132), the game's start screen and leaderboard (C-310, also while the game is paused).
 * Screens at 320, 390 and 1440 (.artifacts/screens/P5-05).
 */

const PAGES = [
  { slug: "terms-of-use", title: "Terms of Use", short: "/terms" },
  { slug: "shop-terms", title: "Shop Terms", short: "/terms/shop" },
  { slug: "privacy-policy", title: "Privacy Policy", short: "/privacy" },
  { slug: "cookie-notice", title: "Cookie Notice", short: null },
  { slug: "review-policy", title: "Review and Fake Review Policy", short: null },
  { slug: "game-rules", title: "Game Rules", short: null },
  { slug: "acceptable-use", title: "Acceptable Use Policy", short: null },
] as const;

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

const DRAFT = "Draft — requires legal review";

const TILE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN48eQOAAVgAqmDUDTiAAAAAElFTkSuQmCC",
  "base64",
);

/** KI-206: park the pointer off the customer rail (it opens on hover at ≥ 1024 px and covers the left column). */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

async function seedShop(
  page: Page,
  data: Record<string, unknown>,
): Promise<{ shopId: string; shopCode: string }> {
  const res = await page.request.post("/api/test/shop", { data, headers: testApiHeaders() });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/** A link points at `path`, and `path` answers 200 (no redirect). */
async function expectLinkTo(page: Page, link: Locator, path: string): Promise<void> {
  await expect(link).toHaveAttribute("href", path);
  const res = await page.request.get(path, { maxRedirects: 0 });
  expect(res.status(), path).toBe(200);
}

/** Follows a same-tab link and checks the policy page it lands on. */
async function followTo(page: Page, link: Locator, path: string, title: string): Promise<void> {
  await expectLinkTo(page, link, path);
  await parkPointer(page);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(page.getByTestId("legal-draft")).toHaveText(DRAFT);
}

// One test per page, each with its own budget: all seven in one test ran out of 240 s on a loaded laptop (KI-367).
for (const { slug, title } of PAGES) {
  test(`[P5-05] the ${title} page opens signed out, marked as a draft, axe-clean and readable at 320`, async ({
    page,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const path = `/legal/${slug}`;
    await page.setViewportSize({ width: SIZES[1][0], height: SIZES[1][1] });
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByTestId("legal-draft")).toHaveText(DRAFT);
    // DR-02 (T-23): real demo users read the drafts, so each says the site is a demo.
    await expect(page.getByTestId("legal-demo")).toContainText(
      "This is a demo version of Moz Rewards.",
    );
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    // The site policies link to each other (the page itself is the current one) and back to the start page.
    const nav = page.getByRole("navigation", { name: "Policies" });
    await expect(nav.getByRole("link")).toHaveCount(PAGES.length);
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(page.getByTestId("legal-back")).toHaveAttribute("href", "/");
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => v.id),
      path,
    ).toEqual([]);
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(0);
      await shoot(`legal-${slug}-${String(w)}`);
    }
  });
}

test("[P5-05] /terms, /terms/shop and /privacy serve Terms of Use, Shop Terms and the Privacy Policy, canonical to the short address", async ({
  page,
}) => {
  for (const { slug, title, short } of PAGES) {
    if (!short) continue;
    const res = await page.goto(short);
    expect(res?.status(), short).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${short}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.getByTestId("legal-draft")).toHaveText(DRAFT);
    await expect(page.locator(`[data-legal="${slug}"]`)).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      new RegExp(`${short}$`),
    );
    // The long address is the same page, and names the short one as canonical too.
    await page.goto(`/legal/${slug}`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      new RegExp(`${short}$`),
    );
  }
});

test("[P5-05] with JavaScript off every policy page is readable: title, draft marker, sections and policy links", async ({
  browser,
  baseURL,
}) => {
  const context = await newClientContext(browser, baseURL ?? "", {
    javaScriptEnabled: false,
    viewport: { width: 320, height: 640 },
  });
  const raw = await context.newPage();
  for (const { slug, title } of PAGES) {
    const res = await raw.goto(`/legal/${slug}`);
    expect(res?.status(), slug).toBe(200);
    await expect(raw.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(raw.getByTestId("legal-draft")).toBeVisible();
    await expect(raw.getByRole("heading", { level: 2 }).first()).toBeVisible();
    await expect(raw.getByRole("navigation", { name: "Policies" }).getByRole("link")).toHaveCount(
      PAGES.length,
    );
    expect(
      await raw.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      slug,
    ).toBeLessThanOrEqual(0);
  }
  await context.close();
});

test("[P5-05] an unknown policy page is the 404 page", async ({ page }) => {
  for (const path of ["/legal/unknown", "/terms/unknown"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("We can't find that page");
  }
});

test("[P5-05] the shop landing footer's Terms and Privacy links answer 200 and land on the pages (C-51)", async ({
  page,
}) => {
  const { shopCode } = await seedShop(page, { status: "active", name: "Footer Café" });
  for (const [name, path, title] of [
    ["Terms", "/terms", "Terms of Use"],
    ["Privacy", "/privacy", "Privacy Policy"],
  ] as const) {
    await page.goto(`/s/${shopCode.toLowerCase()}`);
    const footer = page.locator("footer").filter({ hasText: "Powered by Moz Rewards" });
    await followTo(page, footer.getByRole("link", { name, exact: true }), path, title);
  }
});

test("[P5-05] /join links the Shop Terms and the Privacy Policy in a new tab (C-132)", async ({
  page,
}) => {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: TILE }),
  );
  await page.goto("/join");
  await expect(page.getByTestId("join-submit")).toBeEnabled();
  for (const [name, path, title] of [
    ["Shop Terms", "/terms/shop", "Shop Terms"],
    ["Privacy Policy", "/privacy", "Privacy Policy"],
  ] as const) {
    const link = page.getByRole("link", { name, exact: true });
    await expectLinkTo(page, link, path);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    await parkPointer(page);
    const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await tab.waitForLoadState();
    await expect(tab).toHaveURL(new RegExp(`${path}$`));
    await expect(tab.getByRole("heading", { level: 1 })).toHaveText(title);
    await tab.close();
  }
  // The form stayed where it was.
  await expect(page).toHaveURL(/\/join$/);
});

test("[P5-05] the game's start screen and leaderboard link the Game Rules, which stay up while the game is paused (C-310)", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page, {
    status: "active",
    name: "Rules Café",
    memberUserId: me.userId,
  });

  await page.goto("/game");
  await expect(page.getByRole("heading", { level: 1, name: "Stack the Gold" })).toBeVisible();
  // The start screen's header link (outside the thumb-reach panel): a 44 px target named "Game Rules".
  const rules = page.getByRole("link", { name: "Game Rules" });
  await expect(rules).toBeVisible();
  // From md up the link moves into the title row once the page knows it is wide (after hydration, like the
  // still stack beside it), so the box is polled: the locator re-resolves to the link that stays.
  await expect
    .poll(async () => {
      const box = await rules.boundingBox();
      return box ? Math.min(box.width, box.height) : 0;
    })
    .toBeGreaterThanOrEqual(44);
  // For the same reason the focus is asked again when the link it was on has just been replaced (flaky on WebKit, CI
  // 51470233413). `data-hydrated` wouldn't do: the page can hydrate after the root layout sets it.
  await expect(async () => {
    await rules.focus();
    await expect(rules).toBeFocused({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  for (const size of [
    { width: 320, height: 640 },
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ])
    if (test.info().project.name === "chromium") {
      await page.setViewportSize(size);
      await shoot(`game-start-rules-link-${String(size.width)}`, { fullPage: false });
    }
  if (test.info().project.name !== "chromium")
    await shoot("game-start-rules-link", { fullPage: false });
  await followTo(page, page.getByTestId("game-rules-link"), "/legal/game-rules", "Game Rules");

  await page.goto(`/game/leaderboard?shop=${shopId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Leaderboard" })).toBeVisible();
  await shoot("game-board-rules-link", { fullPage: false });
  await followTo(page, page.getByTestId("game-rules-link"), "/legal/game-rules", "Game Rules");

  // Paused for this page's requests only (the flag is global; other specs keep playing): the game is not found,
  // the rules still answer.
  await page.setExtraHTTPHeaders({ ...testApiHeaders(), "x-test-flags": "game_paused" });
  await page.goto("/game");
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
  const res = await page.goto("/legal/game-rules");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Game Rules");
});

test("[P5-05] the leaderboard links the Game Rules before the customer has joined a shop (C-310, P5-B close QA)", async ({
  page,
  signInAs,
}) => {
  await signInAs("customer");
  await page.goto("/game/leaderboard");
  await expect(page.getByText("Join a shop to see its leaderboard")).toBeVisible();
  await followTo(page, page.getByTestId("game-rules-link"), "/legal/game-rules", "Game Rules");
});
