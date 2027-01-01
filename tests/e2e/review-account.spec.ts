import { E2E_PORT, E2E_REVIEW_CODE } from "./support/server-env";
import { expect, newClientContext, storeConsent, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * W7 part 5 (C-327, docs/plans/review-account.md) on the production build: Google Play's reviewers' sign-in page and
 * their path through the app on a phone. One project: the account has one session at a time and the switch is one for
 * the whole server, so two projects would sign each other out. Nobody else sees anything of it while it is on
 * (tests/integration/review-wall*.test.ts); the one other spec that shows its state is admin-content.spec.ts. Every
 * refusal and limit: tests/integration/review-sign-in.test.ts; the card's states: review-access-card.test.tsx.
 */
const PAGE = "/review-sign-in";
const EMAIL = "play-review@mozrewards.invalid";
const SHOP = { id: "e7e1e400-0000-4000-8000-000000000003", name: "Sample Café" };
const SERVER_MS = 15_000;

test.describe.configure({ mode: "serial", timeout: 90_000 });
test.beforeAll(({}, info) => {
  test.skip(
    info.project.name !== "pixel7" || Boolean(process.env.E2E_BASE_URL),
    "one review account with one session: one project, local server only",
  );
});

const testApi = async (action: string): Promise<void> => {
  const res = await fetch(`http://localhost:${String(E2E_PORT)}/api/test/${action}`, {
    method: "POST",
    headers: testApiHeaders(),
  });
  expect(res.status, action).toBe(200);
};
// Also after a failure: the switch never stays on for the specs that follow.
test.afterAll(async ({}, info) => {
  if (info.project.name === "pixel7" && !process.env.E2E_BASE_URL) await testApi("review-close");
});

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );

const noHorizontalScroll = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(0);

/** The admin owner's card: press the switch, confirm, read the state the server answers with. */
async function setAccess(page: Page, to: "on" | "off"): Promise<Locator> {
  await page.goto("/admin/content");
  await hydrated(page);
  const card = page.getByRole("region", { name: "Google Play reviewers" });
  await card.getByRole("switch", { name: "Reviewers can sign in" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: to === "on" ? "Turn on" : "Turn off", exact: true })
    .click();
  await expect(card.getByTestId("review-access-state")).toHaveText(
    to === "on" ? /^Open until / : "Off",
    { timeout: SERVER_MS },
  );
  return card;
}

async function typeIn(page: Page, code: string): Promise<void> {
  await page.goto(PAGE);
  await hydrated(page);
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Review code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function signIn(page: Page): Promise<void> {
  await typeIn(page, E2E_REVIEW_CODE);
  await expect(page).toHaveURL(/\/wallet$/, { timeout: SERVER_MS });
}

const signedInAs = async (page: Page): Promise<string | null> => {
  const body = (await (await page.request.get("/api/auth/get-session")).json()) as {
    user: { email: string };
  } | null;
  return body?.user.email ?? null;
};

test("[P5-13] W7: while the switch is off the reviewers' page is a 404", async ({ page }) => {
  const res = await page.goto(PAGE);
  expect(res?.status()).toBe(404);
  await expect(page.getByLabel("Review code")).toHaveCount(0);
});

test("[P5-13] W7: an admin owner turns it on; the page opens, unindexed, and fits 320 px", async ({
  page,
  signInAs,
  baseURL,
  shoot,
}) => {
  await signInAs("admin_owner");
  const card = await setAccess(page, "on");
  await card.scrollIntoViewIfNeeded();
  await shoot("review-access-card-on", { fullPage: false });
  await testApi("review-content");

  await page.context().clearCookies();
  await storeConsent(page.context(), baseURL ?? ""); // the cookie notice would sit over the form in the shots
  const res = await page.goto(PAGE);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  await hydrated(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("App review sign in");
  await shoot("review-sign-in");
  await page.setViewportSize({ width: 320, height: 640 });
  await noHorizontalScroll(page);
  await shoot("review-sign-in-320");
  // The guard's axe scan runs on the page a test ends on: this one.
});

test("[P5-13] W7: a wrong code gives no session; the right one opens a wallet with the sample café only", async ({
  page,
  shoot,
}) => {
  await typeIn(page, E2E_REVIEW_CODE.toLowerCase());
  const refusal = page.getByRole("alert").filter({ hasText: "That didn't work" });
  await expect(refusal).toBeVisible({ timeout: SERVER_MS });
  await expect(page).toHaveURL(new RegExp(`${PAGE}$`));
  expect(await signedInAs(page)).toBeNull();
  await shoot("review-sign-in-refused");

  await signIn(page);
  expect(await signedInAs(page)).toBe(EMAIL);
  await expect(page.getByTestId("wallet-card")).toHaveCount(1);
  await expect(page.getByTestId("wallet-card")).toContainText(SHOP.name);
  await shoot("review-wallet");
});

test("[P5-13] W7: the reviewer's way through the app, and out", async ({
  page,
  request,
  shoot,
}) => {
  test.setTimeout(180_000);
  // Real ones beside the samples, so "only the samples" means something.
  const post = async <T>(action: string, data: unknown): Promise<T> => {
    const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
    expect(res.status(), action).toBe(200);
    return (await res.json()) as T;
  };
  const { shopId } = await post<{ shopId: string }>("shop", {
    status: "active",
    name: "Real Bakery",
  });
  await post("offers", { shopId, offers: [{ title: "Real offer" }] });
  await post("market-listings", {
    sellerName: "Real Seller",
    listings: [{ title: "Real lamp", pricePence: 1_000, category: "home" }],
  });
  await signIn(page);

  await test.step("the shop's card, and rating a visit: the same choices for every star", async () => {
    await page.goto(`/shops/${SHOP.id}`);
    await hydrated(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SHOP.name);
    await shoot("review-shop-card");
    const seen: string[] = [];
    for (const stars of [1, 2, 3, 4, 5]) {
      await page.goto(`/shops/${SHOP.id}?rate=1`);
      const sheet = page.getByRole("dialog", { name: `How was ${SHOP.name}?` });
      await expect(sheet).toBeVisible({ timeout: SERVER_MS });
      await sheet
        .getByRole("radio", { name: stars === 1 ? "1 star" : `${String(stars)} stars` })
        .click();
      await sheet.getByTestId("review-submit").click();
      const ask = page.getByRole("dialog", { name: `What could ${SHOP.name} do better?` });
      await expect(ask).toBeVisible({ timeout: SERVER_MS });
      const walk = [await ask.ariaSnapshot()];
      // By key: the sheet drops a pointer's press within 300 ms of a new step (KI-296).
      await ask.getByRole("button", { name: "Skip", exact: true }).press("Enter");
      await expect(ask).toBeHidden({ timeout: SERVER_MS });
      walk.push(await sheet.getByTestId("review-actions").ariaSnapshot());
      seen.push(walk.join("\n---\n").replace(/^.*"Test chip .*\n/gm, ""));
      if (stars === 1) await shoot("review-rate-choices", { fullPage: false });
      if (stars === 5) {
        await sheet.getByRole("button", { name: "Send to the shop privately" }).press("Enter");
        await expect(page.getByRole("dialog", { name: "We heard you" })).toBeVisible({
          timeout: SERVER_MS,
        });
      }
    }
    for (const walk of seen) expect(walk).toBe(seen[0]);
  });

  await test.step("offers and the Market: the samples only", async () => {
    await page.goto("/offers");
    await hydrated(page);
    const offers = page.getByTestId("feed-offer");
    await expect(offers.filter({ hasText: "Two for one on hot drinks" }).first()).toBeVisible();
    await expect(offers.filter({ hasText: "Free flavour shot today" }).first()).toBeVisible();
    await expect(offers.filter({ hasNotText: SHOP.name })).toHaveCount(0);
    await shoot("review-offers");
    await page.goto("/market");
    await hydrated(page);
    const listings = page.getByTestId("listing-card");
    await expect(listings).toHaveCount(3);
    await expect(listings.filter({ hasText: "Sample: " })).toHaveCount(3);
    await shoot("review-market");
  });

  await test.step("a sample seller's number, by the ordinary button", async () => {
    await page.getByTestId("listing-card").filter({ hasText: "Sample: desk lamp" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sample: desk lamp", {
      timeout: SERVER_MS,
    });
    await hydrated(page);
    await page.getByTestId("reveal-button").click();
    // No age sheet: the account is 18+ from its seed.
    await expect(page.getByTestId("reveal-call")).toHaveAttribute("href", "tel:+447700900123", {
      timeout: SERVER_MS,
    });
    await shoot("review-market-number");
  });

  await test.step("a game, to game over", async () => {
    type Hook = { running: () => boolean; aim: (to: "miss") => void };
    await page.goto("/game");
    await expect(page.getByTestId("game-play")).toBeEnabled();
    await page.getByTestId("game-play").click();
    await page.waitForFunction(
      () => (window as unknown as { __mozGame?: Hook }).__mozGame?.running() === true,
    );
    await page.evaluate(() => (window as unknown as { __mozGame?: Hook }).__mozGame?.aim("miss"));
    await page.getByTestId("game-surface").click({ position: { x: 40, y: 200 } });
    await expect(page.getByTestId("game-over")).toBeVisible({ timeout: 30_000 });
    await shoot("review-game-over", { fullPage: false });
  });

  await test.step("settings, and the delete page's test-account note", async () => {
    await page.goto("/me");
    await hydrated(page);
    await shoot("review-me");
    await page.goto("/notifications/settings");
    await hydrated(page);
    await shoot("review-notification-settings");
    await page.goto("/me/privacy/delete");
    await hydrated(page);
    await page.getByRole("checkbox", { name: /^I understand that my account/ }).click();
    await page.getByTestId("delete-confirm").click();
    await expect(page.getByTestId("delete-error")).toHaveText(
      "This is a test account, so this isn't available here.",
      { timeout: SERVER_MS },
    );
    expect(await signedInAs(page)).toBe(EMAIL);
    await shoot("review-delete-note");
  });

  await page.goto("/me/security");
  await hydrated(page);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/, { timeout: SERVER_MS });
  expect(await signedInAs(page)).toBeNull();
});

test("[P5-13] W7: switched off, the reviewer's open session is refused at once and the page is a 404", async ({
  page,
  signInAs,
  browser,
  baseURL,
}) => {
  const phone = await newClientContext(browser, baseURL ?? "");
  const reviewer = await phone.newPage();
  await signIn(reviewer);
  await signInAs("admin_owner");
  await setAccess(page, "off");
  await reviewer.goto("/wallet");
  await expect(reviewer).toHaveURL(/\/sign-in/, { timeout: SERVER_MS });
  await expect(reviewer.getByText(SHOP.name)).toHaveCount(0);
  expect(await signedInAs(reviewer)).toBeNull();
  expect((await reviewer.goto(PAGE))?.status()).toBe(404);
  await phone.close();
});
