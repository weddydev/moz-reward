import path from "node:path";
import { type APIRequestContext, type Page } from "@playwright/test";
import { apply } from "./support/applications";
import { expect, test, testApiHeaders, uniqueEmail } from "./support/test";
import { expectScreen, isVisualProject, prepareVisual, showSeededOnly } from "./support/visual";

/**
 * P5-10: visual baselines of the 20 key screens (DESIGN §15) on mobile WebKit, mobile Chromium and desktop,
 * per OS (`-darwin` from the Mac, `-linux` from `pnpm e2e:linux`). Tagged @visual: left out of ordinary runs,
 * included with VISUAL=1 (`pnpm e2e:visual`, `pnpm gate:phase`). The harness (support/visual.ts) fixes the page
 * clock, holds SSE, emulates reduced motion, waits for fonts and images and disables animations; each test seeds
 * its data with fixed names (DESIGN §15 sample data) and masks what only the server's clock or a factory decides.
 * Lists the whole E2E database feeds (offers feed, Market) show only this test's cards (`showSeededOnly`).
 */

const SHOP = "Brew & Bloom Café";
/** makeCustomerProfile's default name (DESIGN §15's sample customer). */
const CUSTOMER = "Aisha Khan";

type ShopBody = {
  status: "active";
  name: string;
  details?: boolean;
  cover?: boolean;
  programme?: true | "sample";
  memberUserId?: string;
  member?: {
    purchaseCount?: number;
    progressGold?: number;
    ingotsCompleted?: number;
    lastVisitDaysAgo?: number;
    phone?: string;
  };
  visits?: number;
  openRequests?: number;
};

async function api<T>(
  request: APIRequestContext,
  action: string,
  data: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return (await res.json()) as T;
}

const seedShop = (request: APIRequestContext, body: ShopBody) =>
  api<{ shopId: string; shopCode: string }>(request, "shop", body);

/** Serves the seeded cover (`cover: true`) from the fixture; the app itself never serves that path. */
async function serveCover(page: Page): Promise<void> {
  await page.route("**/e2e-fixtures/shop-cover.jpg", (route) =>
    route.fulfill({
      path: path.join(__dirname, "fixtures", "shop-cover.jpg"),
      contentType: "image/jpeg",
    }),
  );
}

/** Offer banners from the dev CDN: the fixture photo in place of the flat stub (as offers-feed.spec). */
async function serveBanners(page: Page): Promise<void> {
  await page.route("**/dev-cdn/public/shops/**", (route) =>
    route.fulfill({
      path: path.join(__dirname, "fixtures", "shop-cover.jpg"),
      contentType: "image/jpeg",
    }),
  );
}

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
    undefined,
    { timeout: 15_000 },
  );

/**
 * KI-206: the pointer rests at the top left, over the customer rail, which opens on hover from 1024 px. Parked at the
 * top right, as a real pointer would be.
 */
async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move((page.viewportSize()?.width ?? 1440) - 1, 1);
}

/** The ingot's pour lands on its end state (reduced motion: at once; KI-10 on Linux WebKit: a slow first frame). */
const ingotDone = (page: Page) =>
  expect(page.locator(".ingot-pour").first()).toHaveAttribute("data-ingot-state", "done", {
    timeout: 15_000,
  });

/**
 * A request's member ID (a factory's random code). When it was asked is hidden in a fixed box (visual-server-clock.css:
 * a mask's width followed the text, KI-383). Open requests show Approve and Reject, not a "waiting" line, so there is
 * none to mask (every mask must show, `expectScreen`).
 */
const requestMasks = (page: Page) => [page.getByTestId("request-member-id")];

/** A member of the sample shop (DESIGN §15: ingot 720/1,000, reward "Free coffee & cake"). */
const SAMPLE_MEMBER = { purchaseCount: 12, progressGold: 720, ingotsCompleted: 2 };

/** Offers of the sample shop, titled so no other spec's offer matches (the feed is every shop's). */
const OFFERS = {
  featured: "2-for-1 brunch at Brew & Bloom",
  plain: "Free cookie with any Brew & Bloom coffee",
  drop: "Half-price Brew & Bloom cake today",
};

/**
 * The shop pages' own offers (screens 1 and 4: "today's offer", the offers carousel), titled apart from `OFFERS` so
 * the offers feed's shot (screen 7), which keeps the first card of each of its titles, never picks one of these.
 * Not featured: the Featured slots (max 3) stay the feed's.
 */
const SHOP_OFFERS = [
  { title: "Brew & Bloom flat white for £1 today", kind: "daily_drop" },
  { title: "Free pastry with any Brew & Bloom latte" },
];

/**
 * The sample shop (or `shop`) with its offers (DESIGN §15's three by default). The featured booking can be refused
 * when the three projects book at the same moment (the test API trims older bookings, then inserts, and the max-3
 * guard sees the others' rows), so a refused seed is tried again with a new shop; a half-seeded shop's cards are the
 * same and hidden as copies.
 */
async function seedOffers(
  page: Page,
  shop: Partial<ShopBody> = {},
  offers: readonly Record<string, unknown>[] = [
    { title: OFFERS.featured, featured: true },
    { title: OFFERS.plain },
    { title: OFFERS.drop, kind: "daily_drop" },
  ],
): Promise<{ ids: string[]; shopId: string; shopCode: string }> {
  let seeded = { ids: [] as string[], shopId: "", shopCode: "" };
  await expect(async () => {
    const { shopId, shopCode } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      ...shop,
    });
    const { ids } = await api<{ ids: string[] }>(page.request, "offers", { shopId, offers });
    seeded = { ids, shopId, shopCode };
  }).toPass({ timeout: 20_000 });
  return seeded;
}

test.describe("[P5-10] key screen visual baselines", { tag: "@visual" }, () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!isVisualProject(testInfo.project.name), "baselines: iphone14, pixel7, desktop1440");
    // Seeding, a production page and (Linux WebKit) a slow first frame (KI-10).
    test.setTimeout(90_000);
    await prepareVisual(page);
  });

  test("[P5-10] screen 1 shop landing looks as approved", async ({ page }) => {
    // DESIGN §15: the reward preview (a programme) and today's offer.
    const { shopCode } = await seedOffers(page, { cover: true }, SHOP_OFFERS);
    await serveCover(page);
    // No `?src=`: the entry gate plays only for a scan, and the screen is the page under it.
    await page.goto(`/s/${shopCode}`);
    await expect(page.getByTestId("landing-name")).toHaveText(SHOP);
    await expect(page.getByTestId("landing-reward")).toBeVisible();
    await expectScreen(page, 1, {
      // Open/closed and the hours (today's row) follow the server's clock, which E2E can't fix: hidden in fixed boxes
      // on every shot (visual-server-clock.css). The offer's last day is masked (a short line; its width varies a little).
      mask: [page.getByTestId("landing-offer").locator("span.text-small")],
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

  test("[P5-10] screen 3 wallet looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: me.userId,
      member: { ...SAMPLE_MEMBER, lastVisitDaysAgo: 2 },
    });
    await seedShop(page.request, {
      status: "active",
      name: "Corner Grocer",
      programme: "sample",
      memberUserId: me.userId,
      member: { purchaseCount: 4, progressGold: 300 },
    });
    await page.goto("/wallet");
    await expect(page.getByTestId("wallet-card")).toHaveCount(2);
    await hydrated(page);
    await parkPointer(page);
    // The greeting (Good morning/evening) and each card's opening-hours badge follow the server's clock: hidden in
    // fixed boxes, not masked (a mask over the stacked first card's badge moved with its text, KI-383).
    await expectScreen(page, 3);
  });

  test("[P5-10] screen 4 shop page looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    // DESIGN §15: the offers carousel.
    const { shopId } = await seedOffers(
      page,
      { cover: true, memberUserId: me.userId, member: SAMPLE_MEMBER },
      SHOP_OFFERS,
    );
    await serveCover(page);
    await page.goto(`/shops/${shopId}`);
    await expect(page.getByRole("heading", { level: 1, name: SHOP })).toBeVisible();
    await ingotDone(page);
    await hydrated(page);
    await parkPointer(page);
    await expectScreen(page, 4, {
      // Open/closed and the hours (today's row) are hidden in fixed boxes (visual-server-clock.css); the member card's
      // random ID and month are masked.
      mask: [
        page.locator(".m-mc-id"),
        page.locator(".m-mc-since"),
        // The offers' countdowns ("Ends in 3h 56m", "Ends 25 Dec"): the server's clock, whole line (its width varies).
        page.getByTestId("shop-offers").locator("p:has(> [data-testid=offer-ends])"),
      ],
    });
  });

  test("[P5-10] screen 5 gold vault looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    const { shopId } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: me.userId,
      member: SAMPLE_MEMBER,
    });
    await page.goto(`/vault/${shopId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Your Gold Vault" })).toBeVisible();
    await ingotDone(page);
    await hydrated(page);
    await parkPointer(page);
    await expectScreen(page, 5);
  });

  test("[P5-10] screen 6 rate your visit looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    const { shopCode } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: me.userId,
      visits: 1,
    });
    await page.goto(`/s/${shopCode}`);
    await hydrated(page);
    await page.getByTestId("landing-rate").click();
    const sheet = page.getByRole("dialog", { name: `How was ${SHOP}?` });
    await expect(sheet).toBeVisible({ timeout: 15_000 });
    await sheet.getByRole("radio", { name: "5 stars" }).click();
    await sheet.getByTestId("review-submit").click();
    // P5-14 W8: the pop-up over the stars is the screen's picture (DESIGN §15 row 6).
    const ask = page.getByRole("dialog", { name: `What could ${SHOP} do better?` });
    await ask.getByRole("button", { name: "Quick service" }).click();
    await ask.getByLabel("Add a note (optional)").fill("Lovely oat latte, in and out in minutes.");
    await expect(ask.getByRole("button", { name: "Skip" })).toBeVisible();
    await expect
      .poll(() =>
        ask.evaluate((el) =>
          el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
        ),
      )
      .toBe(true);
    // The sheet over the page: the viewport the person sees.
    await expectScreen(page, 6, {
      fullPage: false,
      // The page under the sheet: its open/closed line, hours and member card follow the server's clock or a factory.
      // Hidden, not masked: a mask is drawn over the sheet too.
      stylePath: path.join(__dirname, "support", "visual-rate-sheet.css"),
    });
  });

  test("[P5-10] screen 7 offers feed looks as approved", async ({ page }) => {
    await serveBanners(page);
    await seedOffers(page);
    await page.goto("/offers");
    await hydrated(page);
    await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
    await showSeededOnly(page.getByTestId("offers-drops").getByTestId("feed-offer"), [OFFERS.drop]);
    // A featured slot shows its shop's first offer: the sample shop's Daily Drop.
    await showSeededOnly(page.getByTestId("offers-featured").getByTestId("feed-offer"), [
      OFFERS.drop,
    ]);
    // The strip's first card is the big one on desktop, and the oldest booking comes first: in a full run another
    // spec's, hidden here. Ours takes its place (KI-519).
    await page
      .getByTestId("offers-featured")
      .getByTestId("feed-offer")
      .filter({ visible: true })
      .first()
      .evaluate((el) => {
        const item = el.closest("li");
        item?.parentElement?.prepend(item);
      });
    await showSeededOnly(page.getByTestId("offers-list").getByTestId("feed-offer"), [
      OFFERS.drop,
      OFFERS.plain,
      OFFERS.featured,
    ]);
    await parkPointer(page);
    await expectScreen(page, 7, {
      // "Ends in …" counts down on the server's clock: its whole line is masked, as the text's width changes.
      mask: [page.locator("p:has(> [data-testid=offer-ends])")],
      // "Show more" is there once the database holds more than a page of offers (other specs', repeats).
      hide: [page.getByTestId("offers-more")],
    });
  });

  /**
   * Screen 8's shop books no Featured slot: the slots (max 3 at an instant) are shared by every project's run, and a
   * later seed trims an earlier one, so the "Featured" label came and went (KI-383). Screen 7 shows the Featured look.
   */
  const SCREEN_8_OFFERS = [
    { title: OFFERS.featured },
    { title: OFFERS.plain },
    { title: OFFERS.drop, kind: "daily_drop" },
  ];

  for (const signedIn of [false, true])
    test(`[P5-10] screen 8 offer detail${signedIn ? " (signed in)" : ""} looks as approved`, async ({
      page,
      signInAs,
    }) => {
      // Signed in: a member of the shop, so the page offers Claim (DESIGN §15), not "Join … to claim".
      const me = signedIn ? await signInAs("customer") : null;
      await serveBanners(page);
      const {
        ids: [, plainId],
      } = await seedOffers(page, me ? { memberUserId: me.userId } : {}, SCREEN_8_OFFERS);
      await page.goto(`/offers/${plainId ?? ""}`);
      await expect(page.getByRole("heading", { level: 1, name: OFFERS.plain })).toBeVisible();
      await hydrated(page);
      await parkPointer(page);
      await expectScreen(page, 8, {
        ...(signedIn ? { state: "signed-in" } : {}),
        // The validity date and the countdowns follow the server's clock; the shop's open/closed line is hidden in a
        // fixed box (visual-server-clock.css).
        mask: [page.getByTestId("offer-page-validity"), page.getByTestId("offer-ends")],
      });
    });

  /** Market listings with fixed titles, sold by DESIGN §15's sample customer. */
  const LISTINGS = [
    { title: "Road bike 54 cm, Camden", pricePence: 12_000, category: "sports" },
    // A second sports item: the road bike's "Similar near you" (screen 10).
    { title: "Cycling helmet, Camden", pricePence: 2_500, category: "sports" },
    { title: "Desk lamp, Camden", pricePence: 1_200, category: "home" },
    { title: "PlayStation 5, Camden", pricePence: 32_000, category: "electronics" },
    { title: "3-seater sofa, Camden", pricePence: 0, category: "home" },
    { title: "Children's books, Camden", pricePence: 850, category: "books" },
  ];

  /** "Just now", "Posted just now": a listing's age, from the server's clock. */
  const listingAges = (page: Page) => page.locator(":has(> svg.lucide-clock)");

  const seedListings = (page: Page) =>
    api<{ ids: string[] }>(page.request, "market-listings", {
      sellerName: CUSTOMER,
      listings: LISTINGS,
    });

  test("[P5-10] screen 9 marketplace looks as approved", async ({ page }) => {
    await seedListings(page);
    await page.goto("/market");
    await hydrated(page);
    await expect(page.getByRole("heading", { level: 1, name: "Market" })).toBeVisible();
    await showSeededOnly(
      page.getByTestId("listing-grid").getByTestId("listing-card"),
      LISTINGS.map((l) => l.title),
    );
    await parkPointer(page);
    // "Show more" is there once the database holds more than a page of listings (other specs', repeats).
    await expectScreen(page, 9, {
      mask: [listingAges(page)],
      hide: [page.getByTestId("market-more")],
    });
  });

  test("[P5-10] screen 10 listing detail looks as approved", async ({ page }) => {
    const { ids } = await seedListings(page);
    await page.goto(`/market/${ids[0] ?? ""}`);
    await expect(
      page.getByRole("heading", { level: 1, name: LISTINGS[0]?.title ?? "" }),
    ).toBeVisible();
    await hydrated(page);
    await showSeededOnly(page.getByTestId("listing-similar").getByTestId("listing-card"), [
      "Cycling helmet, Camden",
    ]);
    await parkPointer(page);
    await expectScreen(page, 10, {
      // Posted when, and the seller's "Member since <month>": the server's clock.
      mask: [listingAges(page), page.locator(":has(> svg.lucide-calendar-days)")],
    });
  });

  test("[P5-10] screen 11 create listing looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    await api(page.request, "market-adult", { userId: me.userId });
    await page.goto("/market/sell");
    await expect(page.getByRole("heading", { level: 1, name: "Sell an item" })).toBeVisible();
    await hydrated(page);
    await parkPointer(page);
    await expectScreen(page, 11);
  });

  test("[P5-10] screen 12 me looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    await seedShop(page.request, {
      status: "active",
      name: SHOP,
      programme: "sample",
      memberUserId: me.userId,
      visits: 2,
    });
    await page.goto("/me");
    await expect(page.getByTestId("me-profile")).toBeVisible();
    await hydrated(page);
    await parkPointer(page);
    // "Member since <month>" under the name: the server's month at seeding.
    await expectScreen(page, 12, {
      mask: [page.getByTestId("me-profile").getByText(/^Member since /)],
    });
  });

  test("[P5-10] screen 13 notifications looks as approved", async ({ page, signInAs }) => {
    const me = await signInAs("customer");
    const { shopId } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      programme: "sample",
      memberUserId: me.userId,
    });
    await api(page.request, "inbox", {
      userId: me.userId,
      shopId,
      // Seconds old, so every row is "Today" (the groups follow the server's date; rows minutes old split into
      // "Yesterday" just after midnight, KI-383) and no text carries a date.
      items: [
        { type: "private_offer", minutesAgo: 0.05 },
        { type: "request_approved", minutesAgo: 0.1 },
        { type: "referral_bonus", minutesAgo: 0.15 },
        { type: "reward_redeemed", minutesAgo: 0.2, read: true },
      ],
    });
    await page.goto("/notifications");
    await expect(page.getByTestId("inbox-list").getByTestId("inbox-row")).toHaveCount(4);
    await hydrated(page);
    await parkPointer(page);
    await expectScreen(page, 13, { mask: [page.getByTestId("inbox-row-time")] });
  });

  test("[P5-10] screen 14 shop registration looks as approved", async ({ page }) => {
    await page.goto("/join");
    await expect(page.getByTestId("join-card")).toBeVisible();
    await expectScreen(page, 14);
  });

  test("[P5-10] screen 15 shop dashboard home looks as approved", async ({ page, signInAs }) => {
    const { shopId } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      openRequests: 2,
    });
    await signInAs("owner", { shopId });
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("overview-queue").getByTestId("request-row")).toHaveCount(2);
    await hydrated(page);
    await expectScreen(page, 15, {
      // The week's chart is labelled with the server's weekdays.
      mask: [page.getByTestId("visits-chart"), ...requestMasks(page)],
    });
  });

  test("[P5-10] screen 16 customer profile (CRM) looks as approved", async ({
    page,
    request,
    signInAs,
  }) => {
    // The customer signs in on their own cookie jar (`request`), so the page stays the owner's.
    const customer = await api<{ userId: string }>(request, "session", { role: "customer" });
    const { shopId } = await seedShop(request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: customer.userId,
      member: { phone: "+447400123456" },
      visits: 2,
    });
    await signInAs("owner", { shopId });
    await page.goto("/dashboard/customers");
    await hydrated(page);
    // A table row's button on desktop, a card link on phones.
    await page
      .getByRole("button", { name: `Open ${CUSTOMER}` })
      .or(page.getByRole("link", { name: new RegExp(`^${CUSTOMER}`) }))
      .first()
      .click();
    await expect(page.getByTestId("customer-profile-name")).toHaveText(CUSTOMER);
    await hydrated(page);
    await expectScreen(page, 16, {
      // The member ID (random), the joined date and the visits' dates (the server's day).
      mask: [
        page.getByTestId("customer-profile-member-id"),
        page.locator("dt:text-is('Joined') + dd"),
        page.locator("[data-testid=customer-history] time"),
      ],
    });
  });

  test("[P5-10] screen 17 create offer looks as approved", async ({ page, signInAs }) => {
    const { shopId } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
    });
    await signInAs("owner", { shopId });
    await page.goto("/dashboard/offers/new");
    await expect(page.getByTestId("offer-editor")).toBeVisible({ timeout: 15_000 });
    await hydrated(page);
    await expectScreen(page, 17, {
      // The default end date (a week from the server's today) in the form and the live preview. The start date shows
      // only when "Start as soon as it's published" is off (on by default).
      mask: [page.getByTestId("offer-end-date"), page.getByTestId("offer-validity")],
    });
  });

  test("[P5-10] screen 18 points requests looks as approved", async ({ page, signInAs }) => {
    const { shopId } = await seedShop(page.request, {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      openRequests: 3,
    });
    await signInAs("owner", { shopId });
    await page.goto("/dashboard/requests");
    await expect(page.getByTestId("request-row")).toHaveCount(3);
    await hydrated(page);
    await expectScreen(page, 18, { mask: requestMasks(page) });
  });

  test("[P5-10] screen 19 super admin overview looks as approved", async ({ page, signInAs }) => {
    await signInAs("admin_owner");
    // The board's numbers come from the Overview fixture (P4-08), put in the role's 60 s cache. Another spec may
    // clear it between the call and the load, so it is set again until the fixture's numbers show.
    await expect(async () => {
      await api(page.request, "overview-fixture", { on: true });
      await page.goto("/admin");
      await expect(page.getByRole("list", { name: "Key numbers" })).toContainText("14,250", {
        timeout: 2_000,
      });
    }).toPass({ timeout: 30_000 });
    await hydrated(page);
    await expectScreen(page, 19, {
      // The newest applications (every spec's) and the worker row are hidden, as in portal-shells.spec.
      stylePath: path.join(__dirname, "support", "visual-admin-board.css"),
    });
  });

  test("[P5-10] screen 20 application review looks as approved", async ({ page, signInAs }) => {
    // Short: with a longer label the address took one line or two at 390 px, by its random letters (KI-297).
    await apply(page, SHOP, uniqueEmail("va"));
    await prepareVisual(page); // apply() ends with unrouteAll, which drops the held SSE route
    await signInAs("admin_owner");
    await page.goto("/admin/applications");
    await expect(page.getByRole("heading", { level: 1, name: "Applications" })).toBeVisible();
    // Every project and repeat applies with the same details; any one of them is the same screen.
    await page.getByTestId("application-link").filter({ hasText: SHOP }).first().click();
    await expect(page).toHaveURL(/\/admin\/applications\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name: SHOP })).toBeVisible();
    await hydrated(page);
    await expectScreen(page, 20, {
      mask: [
        // A unique email per run; the dates follow the server's today.
        page.locator("dt:text-is('Email') + dd"),
        page.locator("dt:text-is('Applied') + dd"),
        page.getByTestId("activation-starts"),
        page.getByTestId("activation-expires"),
        page.getByTestId("activation-paid-on"),
        // "Invoice details set" follows the platform's invoice details, which other specs save.
        page.getByTestId("activation-checklist").locator("li").first(),
      ],
    });
  });
});
