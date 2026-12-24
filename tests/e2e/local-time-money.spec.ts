import { demoModeOn } from "./support/demo-mode";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page, Response } from "@playwright/test";

/**
 * DI-03 (production build): a Saudi shop's page says Open or Closed on Riyadh's clock, a listing priced in riyals
 * shows its price in SAR, and none of the UK words ("UK", "postcode", "Companies House", "£") appear on the screens
 * the demo walk uses, for the customer and for the shop. Demo mode is on for this spec's own requests only
 * (`x-test-flags: demo-mode`, as join-countries.spec.ts); with it off and at UK shops every other spec and the visual
 * job see today's pages. The server's clock can't be frozen in E2E, so each shop's one daily window is placed around
 * Riyadh's time now: on Riyadh's clock the first is open and the second closed, on the UK's (3 hours behind, no
 * clock change in Riyadh) it would be the other way round. Screenshots (Chromium project only): the customer screens
 * at 320, 390 and 1440, the dashboard at 320 and 1440 (.artifacts/screens/untagged).
 */

const UK_WORDS = /\bUK\b|postcode|Companies House|£/i;
const SHOP = "Riyadh Roasters";

/** Riyadh's wall clock now, in minutes after midnight (UTC+3 all year). */
const riyadhMinutes = (): number => {
  const d = new Date();
  return (d.getUTCHours() * 60 + d.getUTCMinutes() + 180) % 1440;
};
const hhmm = (minutes: number): string => {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

async function saudiShop(
  page: Page,
  data: Record<string, unknown>,
): Promise<{ shopId: string; shopCode: string; membershipId?: string }> {
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name: SHOP, country: "SA", details: true, ...data },
    headers: testApiHeaders(),
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string; membershipId?: string };
}

/**
 * Opens a page and waits until all of it is shown. A streamed part sits in `<div hidden id="S:…">` until React moves
 * it into place on a drawn frame, which slow Linux WebKit can hold back for more than 5 s after a load (KI-322: the
 * customer page stayed "hidden", CI 51534901778 and 51499955051). `toHaveText` reads that hidden copy and
 * `innerText` skips it, so without this wait the word check could also pass on a page it never read.
 */
async function openShown(page: Page, path: string): Promise<Response | null> {
  const res = await page.goto(path);
  await expect(page.locator('[hidden][id^="S:"]'), `${path} is fully shown`).toHaveCount(0, {
    timeout: 15_000,
  });
  return res;
}

/**
 * The page's visible text has none of the UK words; a hit names the page and the words around it. A picker's
 * options are left out: the sell form's currency picker rightly offers "British pound (£)" as one choice. So are
 * other sellers' listings ("Similar near you"): each shows its own currency, and in a full run they include the
 * UK listings other specs create, priced in £ (main CI 50927865410).
 */
async function expectNoUkWords(page: Page, where: string): Promise<void> {
  let text = await page.locator("body").innerText();
  for (const option of await page.locator("select option").allInnerTexts())
    text = text.replace(option, "");
  for (const other of await page.getByTestId("listing-similar").allInnerTexts())
    text = text.replace(other, "");
  const hit = UK_WORDS.exec(text);
  expect(
    hit ? `${where}: …${text.slice(Math.max(0, hit.index - 80), hit.index + 80)}…` : null,
  ).toBeNull();
}

const shotsHere = (): boolean => test.info().project.name === "chromium";

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  widths: readonly number[],
): Promise<void> {
  if (!shotsHere()) return;
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    // Nothing wider than the screen, and no stat card's value wider than its card ("SAR 90.00" at 320 px).
    await expect
      .poll(() =>
        page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('[aria-label="Stats"] > li')]
            .filter((el) => el.scrollWidth > el.clientWidth + 1)
            .map((el) => `${el.tagName}.${el.className.slice(0, 40)}`)
            .slice(0, 3),
        ),
      )
      .toEqual([]);
    await shoot(`di03-${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}
const CUSTOMER_WIDTHS = [320, 390, 1440] as const;
const DASHBOARD_WIDTHS = [320, 1440] as const;

test("[DI-03] a Saudi shop's page: Open and Closed on Riyadh's clock, not the UK's", async ({
  page,
  shoot,
}) => {
  test.slow(true, "two shops' pages and three full-page shots");
  const now = riyadhMinutes();
  // Open on Riyadh's clock (closes in 2 hours); the UK's clock (now - 3h) is outside the window.
  const open = await saudiShop(page, { hours: { opens: hhmm(now - 30), closes: hhmm(now + 120) } });
  // Closed on Riyadh's clock (closed an hour ago); the UK's clock (now - 3h) is inside the window.
  const closed = await saudiShop(page, {
    name: "Olaya Bakes",
    hours: { opens: hhmm(now - 210), closes: hhmm(now - 60) },
  });
  await demoModeOn(page);

  await openShown(page, `/s/${open.shopCode}`);
  const closes = hhmm(now + 120);
  await expect(page.getByTestId("landing-status")).toHaveText(
    `Open · closes ${closes === "00:00" ? "midnight" : closes}`,
  );
  await expect(page.getByText("King Fahd Road, Riyadh", { exact: false }).first()).toBeVisible();
  await expectNoUkWords(page, "shop page (open)");
  await shootWidths(page, shoot, "shop-page-open", CUSTOMER_WIDTHS);

  await openShown(page, `/s/${closed.shopCode}`);
  await expect(page.getByTestId("landing-status")).toHaveText(
    new RegExp(`^Closed · opens (?:\\w{3} )?${hhmm(now - 210)}$`),
  );
  await expectNoUkWords(page, "shop page (closed)");
});

test("[DI-03] a listing priced in riyals shows SAR on its card and its page", async ({
  page,
  shoot,
}) => {
  test.slow(true, "the Market, the listing and three full-page shots");
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Faisal Al-Harbi",
      listings: [
        {
          title: `Arabic coffee pot ${String(Date.now())}`,
          pricePence: 2_550,
          currency: "SAR",
          category: "home",
        },
      ],
    },
    headers: testApiHeaders(),
  });
  expect(res.ok(), await res.text()).toBe(true);
  const { ids } = (await res.json()) as { ids: string[] };
  await demoModeOn(page);
  await openShown(page, `/market/${ids[0] ?? ""}`);
  await expect(page.getByTestId("listing-detail-price")).toHaveText("SAR 25.50");
  await expectNoUkWords(page, "listing page");
  await shootWidths(page, shoot, "listing-sar", CUSTOMER_WIDTHS);
});

test("[DI-03] no UK words on the customer's screens of a Saudi shop's walk", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.slow(true, "five customer screens, each shot at three widths");
  const customer = await signInAs("customer");
  const now = riyadhMinutes();
  const { shopId, shopCode } = await saudiShop(page, {
    hours: { opens: hhmm(now - 30), closes: hhmm(now + 120) },
    memberUserId: customer.userId,
    programme: "per_pound",
    visits: 2,
    visitAmountPence: 4_500,
  });
  await demoModeOn(page);

  const screens: Array<[string, string]> = [
    ["shop-page-member", `/s/${shopCode}`],
    ["member-shop", `/shops/${shopId}`],
    ["wallet", "/wallet"],
    ["vault", `/vault/${shopId}`],
  ];
  for (const [name, path] of screens) {
    const res = await openShown(page, path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByText(SHOP).first()).toBeVisible();
    await expectNoUkWords(page, path);
    await shootWidths(page, shoot, name, CUSTOMER_WIDTHS);
  }

  // The sell form with a price in riyals: no postcode district asked for.
  const adult = await page.request.post("/api/test/market-adult", {
    data: { userId: customer.userId },
    headers: testApiHeaders(),
  });
  expect(adult.ok()).toBe(true);
  await openShown(page, "/market/sell");
  await page.getByTestId("sell-currency").selectOption("SAR");
  await expect(page.getByLabel("Price (SAR)")).toBeVisible();
  await expectNoUkWords(page, "/market/sell (SAR)");
  await shootWidths(page, shoot, "sell-sar", CUSTOMER_WIDTHS);
});

test("[DI-03] no UK words on a Saudi shop's dashboard", async ({ page, signInAs, shoot }) => {
  test.slow(true, "every dashboard screen of the walk, five shot at two widths");
  const customer = await signInAs("customer");
  const now = riyadhMinutes();
  const { shopId, membershipId } = await saudiShop(page, {
    hours: { opens: hhmm(now - 30), closes: hhmm(now + 120) },
    memberUserId: customer.userId,
    programme: "per_pound",
    visits: 2,
    visitAmountPence: 4_500,
    openRequests: 1,
    quickPicks: [{ label: "Karak chai", pricePence: 1_200 }],
  });
  await signInAs("owner", { shopId });
  await demoModeOn(page);

  const shots = new Set(["overview", "requests", "loyalty", "analytics", "settings"]);
  const screens: Array<[string, string]> = [
    ["overview", "/dashboard"],
    ["scan", "/dashboard/scan"],
    ["requests", "/dashboard/requests"],
    ["customers", "/dashboard/customers"],
    ["offers", "/dashboard/offers"],
    ["offer-new", "/dashboard/offers/new"],
    ["announcements", "/dashboard/announcements"],
    ["loyalty", "/dashboard/loyalty"],
    ["analytics", "/dashboard/analytics"],
    ["settings", "/dashboard/settings"],
    ["kit", "/dashboard/kit"],
    ["staff", "/dashboard/staff"],
  ];
  for (const [name, path] of screens) {
    const res = await openShown(page, path);
    expect(res?.status(), path).toBe(200);
    await expect(page.locator("main").first()).toBeVisible();
    await expectNoUkWords(page, path);
    if (shots.has(name)) await shootWidths(page, shoot, `dashboard-${name}`, DASHBOARD_WIDTHS);
  }

  // A customer's own page (amounts and times in the shop's money and on its clock).
  await openShown(page, `/dashboard/customers/${membershipId ?? ""}`);
  await expect(page.getByTestId("customer-profile")).toBeVisible();
  await expectNoUkWords(page, "customer detail");
  await shootWidths(page, shoot, "dashboard-customer", DASHBOARD_WIDTHS);
});
