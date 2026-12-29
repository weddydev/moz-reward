import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * IC-2 (production build): /offers shows one country at a time. Every country is on for this spec's own requests only
 * (`x-test-flags: shop-countries` behind the test-API walls); elsewhere only the UK is on and the row is absent. Which
 * offers belong to which country, the cache and Featured are the integration suite's (offers-feed.test.ts).
 */
const FLAGS = { ...testApiHeaders(), "x-test-flags": "shop-countries" };

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function seed(page: Page, country: "GB" | "SA", title: string): Promise<void> {
  const post = async (action: string, data: Record<string, unknown>): Promise<unknown> => {
    const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
    expect(res.status(), action).toBe(200);
    return res.json();
  };
  const shop = (await post("shop", { status: "active", country, details: true })) as {
    shopId: string;
  };
  await post("offers", { shopId: shop.shopId, offers: [{ title }] });
}

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");
const row = (page: Page) => page.getByRole("navigation", { name: "Country" });
const list = (page: Page) => page.getByTestId("offers-list");

test("[IC-2] a visitor starts in the UK, chooses Saudi Arabia, and a search and a reload keep it", async ({
  page,
  shoot,
}) => {
  const tag = unique();
  await seed(page, "GB", `Scone ${tag}`);
  await seed(page, "SA", `Dates ${tag}`);
  await page.setExtraHTTPHeaders(FLAGS);
  await page.goto("/offers");
  await hydrated(page);
  await expect(row(page).getByRole("link", { name: "United Kingdom" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(list(page)).toContainText(`Scone ${tag}`);
  await expect(page.getByText(`Dates ${tag}`)).toHaveCount(0);

  await row(page).getByRole("link", { name: "Saudi Arabia" }).click();
  await expect(page).toHaveURL(/[?&]country=SA/);
  await expect(list(page)).toContainText(`Dates ${tag}`);
  await expect(page.getByText(`Scone ${tag}`)).toHaveCount(0);

  const search = page.getByRole("searchbox", { name: "Search shops or offers" });
  await search.fill(tag);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`q=${tag}&country=SA`));
  await expect(list(page).getByTestId("feed-offer")).toHaveCount(1);
  await expect(list(page)).toContainText(`Dates ${tag}`);

  // The plain address: the cookie remembers the choice.
  await page.goto("/offers");
  await expect(row(page).getByRole("link", { name: "Saudi Arabia" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByText(`Scone ${tag}`)).toHaveCount(0);
  for (const [w, h] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`offers-sa-${String(w)}`);
  }
});

test("[IC-2] near me outside the UK asks for the location only, never a postcode", async ({
  page,
  shoot,
}) => {
  await page.setExtraHTTPHeaders(FLAGS);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      configurable: true,
      value: (_: PositionCallback, no: PositionErrorCallback) => {
        no({ code: 1, message: "denied" } as GeolocationPositionError);
      },
    });
  });
  await page.goto("/offers?country=SA");
  await hydrated(page);
  await page.getByRole("radio", { name: /Near me/ }).click();
  await expect(page.getByTestId("near-location")).toContainText(
    "Allow your location in your browser to see offers near you.",
  );
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByTestId("near-postcode")).toHaveCount(0);
  await shoot("near-sa");
});

/**
 * The served HTML, not a browser with scripts off: there every customer page stays on its loading state (the route's
 * `loading.tsx` streams the page in with a script; FOLLOWUPS "customer pages without scripts").
 */
test("[IC-2] before any script runs, the served links and search form carry the country", async ({
  page,
}) => {
  const tag = unique();
  await seed(page, "SA", `Dates ${tag}`);
  const res = await page.request.get(`/offers?q=${tag}&country=SA`, { headers: FLAGS });
  expect(res.status()).toBe(200);
  const html = await res.text();
  expect(html).toContain(`Dates ${tag}`);
  expect(html).toContain(`href="/offers?q=${tag}&amp;country=IN"`);
  expect(html).toMatch(/<input type="hidden" name="country" value="SA"\/?>/);
  expect(res.headers()["set-cookie"] ?? "").not.toContain("moz-country");
});

test("[IC-2] with only the UK on there is no country row, and an address naming a country changes nothing", async ({
  page,
}) => {
  const tag = unique();
  await seed(page, "GB", `Scone ${tag}`);
  await page.goto(`/offers?q=${tag}&country=SA`);
  await expect(list(page)).toContainText(`Scone ${tag}`);
  await expect(row(page)).toHaveCount(0);
});
