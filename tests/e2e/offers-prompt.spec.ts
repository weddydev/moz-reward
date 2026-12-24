import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

// fix-qa-1212 Customer 6 (human, 12 Dec; PECR, COMPLIANCE §3): offers are never on by default. A member who hasn't
// opted in sees the consent question with one "Get offers from {shop}" button on the shop page and the Offers page;
// one tap opts in (recorded as source `prompt`) and the card goes. Screenshots at 320, 390 and 1440.

const SERVER_MS = 15_000;
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function seedShop(
  page: Page,
  memberUserId: string,
  name = `Bean & Leaf ${Math.random().toString(36).slice(2, 8)}`,
) {
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name, details: true, programme: "sample", memberUserId },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return { name, ...((await res.json()) as { shopId: string; shopCode: string }) };
}

test("[P3-07] a member not opted in (fix-qa-1212) gets one-tap Get offers on the shop page and the Offers page", async ({
  page,
  signInAs,
  shoot,
  isMobile,
}) => {
  test.setTimeout(60_000);
  test.slow(isMobile, "1440 px shots on a phone (KI-233)");
  const size = page.viewportSize() ?? { width: 390, height: 844 };
  const { userId } = await signInAs("customer", { profile: true });
  const first = await seedShop(page, userId);
  const second = await seedShop(page, userId);

  await page.goto("/offers");
  const prompts = page.getByTestId("offers-prompts");
  await expect(prompts.getByTestId("offers-prompt")).toHaveCount(2, { timeout: SERVER_MS });
  await expect(prompts).toContainText(`Get offers and news from ${first.name}?`);
  await expect(prompts).toContainText("We'll send them in the app only, never by email.");
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await shoot(`offers-prompt-${String(width)}`, { fullPage: false });
  }
  await page.setViewportSize(size); // KI-233

  await page.goto(`/shops/${first.shopId}`);
  const card = page.getByTestId("shop-offers-prompt");
  await expect(card).toBeVisible({ timeout: SERVER_MS });
  await page.setViewportSize({ width: 390, height: 844 });
  // Demo fix, 23 Dec: above the Vault card (after the shop's offers, when it has any).
  const top = async (testId: string) => (await page.getByTestId(testId).boundingBox())?.y ?? 0;
  expect(await top("shop-offers-prompt")).toBeLessThan(await top("shop-vault"));
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await card.scrollIntoViewIfNeeded();
    await shoot(`shop-offers-prompt-${String(width)}`, { fullPage: false });
  }
  await page.setViewportSize(size); // KI-233
  // "Not now" folds it to one line, kept over a reload; the line only opens the question again.
  await card.getByTestId("shop-offers-prompt-not-now").click();
  const line = page.getByTestId("shop-offers-prompt-open");
  await expect(card).toHaveCount(0);
  await expect(line).toBeFocused();
  await page.reload();
  await expect(line).toBeVisible({ timeout: SERVER_MS });
  await line.click();
  await expect(card).toBeVisible();
  // KI-52: the toast shows from the action's result while its POST still streams the revalidated page; a reload
  // before that body ends cancels it, and WebKit raises "Load failed" (host WebKit, P4-10 full run, 2 of 2).
  const accepted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined,
  );
  await card.getByTestId("shop-offers-prompt-accept").click();
  await expect(toasts(page).getByText(`You'll get offers from ${first.name}.`)).toBeVisible({
    timeout: SERVER_MS,
  });
  await expect(card).toHaveCount(0);
  await (await accepted).finished();
  await page.reload();
  await expect(page.getByTestId("shop-offers-prompt")).toHaveCount(0);

  // The Offers page now asks only for the shop still not opted in.
  await page.goto("/offers");
  await expect(prompts.getByTestId("offers-prompt")).toHaveCount(1, { timeout: SERVER_MS });
  await expect(prompts.locator(`[data-shop="${second.shopId}"]`)).toBeVisible();
});

test("[P5-14] a shop name of one very long word breaks inside its card: no page is wider than a phone", async ({
  page,
  signInAs,
  shoot,
}) => {
  const { userId } = await signInAs("customer", { profile: true });
  const name = `Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch${Math.random().toString(36).slice(2, 6)}`;
  const shop = await seedShop(page, userId, name);
  await page.setViewportSize({ width: 320, height: 844 });
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );

  await page.goto("/offers");
  const card = page.getByTestId("offers-prompts").getByTestId("offers-prompt");
  await expect(card).toBeVisible({ timeout: SERVER_MS });
  await shoot("offers-prompt-long-name-320", { fullPage: false });
  expect(await overflow()).toBe(0);
  const box = (await card.boundingBox()) ?? { x: 0, width: 999 };
  expect(box.x + box.width).toBeLessThanOrEqual(320);

  // The shop page's card, and the one line it folds to.
  await page.goto(`/shops/${shop.shopId}`);
  const own = page.getByTestId("shop-offers-prompt");
  await expect(own).toBeVisible({ timeout: SERVER_MS });
  await own.getByTestId("shop-offers-prompt-not-now").click();
  const line = page.getByTestId("shop-offers-prompt-open");
  await expect(line).toBeVisible();
  const lineBox = (await line.boundingBox()) ?? { x: 0, width: 999 };
  expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(320);
  expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test("[P3-07] the Wallet asks about one shop; a yes offers notifications there, asked for only on a press", async ({
  page,
  signInAs,
  shoot,
  browserName,
  isMobile,
}) => {
  test.setTimeout(60_000);
  test.slow(isMobile, "1440 px shots on a phone (KI-233)");
  // The browser hasn't been asked yet (a headless one answers "denied" by itself).
  await page.addInitScript(() => {
    const w = window as unknown as { __asks: number };
    w.__asks = 0;
    if (!("Notification" in window)) return;
    Object.defineProperty(Notification, "permission", { get: () => "default" });
    Notification.requestPermission = () => {
      w.__asks += 1;
      return Promise.resolve("denied" as const);
    };
  });
  const { userId } = await signInAs("customer", { profile: true });
  await seedShop(page, userId);
  await seedShop(page, userId);
  await page.goto("/wallet");
  const card = page.getByTestId("wallet-offers-prompt");
  await expect(card).toHaveCount(1, { timeout: SERVER_MS });
  await expect(card).toContainText("Get offers and news from Bean & Leaf");
  await expect(card).toContainText("We'll send them in the app only, never by email.");
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await card.scrollIntoViewIfNeeded();
    await shoot(`wallet-offers-prompt-${String(width)}`, { fullPage: false });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // KI-52: the next visit waits for this POST's body to end, or WebKit raises "Load failed".
  const accepted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined,
  );
  await card.getByTestId("wallet-offers-prompt-accept").click();
  await expect(toasts(page).getByText("You'll get offers from Bean & Leaf")).toBeVisible({
    timeout: SERVER_MS,
  });
  // One card at most: the second shop waits for another visit.
  await expect(card).toHaveCount(0);
  if (browserName === "chromium") {
    const next = page.getByTestId("push-explainer");
    await expect(next).toContainText("See offers as they arrive", { timeout: SERVER_MS });
    await next.scrollIntoViewIfNeeded();
    await shoot("wallet-offers-yes-push-390", { fullPage: false });
    const asks = () => page.evaluate(() => (window as unknown as { __asks: number }).__asks);
    expect(await asks()).toBe(0);
    await next.getByTestId("push-turn-on").click();
    await expect.poll(asks).toBe(1);
  }

  await (await accepted).finished();
  // Another visit asks about the other shop; "Not now" is remembered on this device.
  await page.goto("/wallet");
  await expect(card).toHaveCount(1, { timeout: SERVER_MS });
  await card.getByTestId("wallet-offers-prompt-not-now").click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("wallet-header")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(card).toHaveCount(0);
});
