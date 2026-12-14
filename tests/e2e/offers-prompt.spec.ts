import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

// fix-qa-1212 Customer 6 (human, 12 Dec; PECR, COMPLIANCE §3): offers are never on by default. A member who hasn't
// opted in sees the consent question with one "Get offers from {shop}" button on the shop page and the Offers page;
// one tap opts in (recorded as source `prompt`) and the card goes. Screenshots at 320, 390 and 1440.

const SERVER_MS = 15_000;
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function seedShop(page: Page, memberUserId: string) {
  const name = `Bean & Leaf ${Math.random().toString(36).slice(2, 8)}`;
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
}) => {
  test.setTimeout(60_000);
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

  await page.goto(`/shops/${first.shopId}`);
  const card = page.getByTestId("shop-offers-prompt");
  await expect(card).toBeVisible({ timeout: SERVER_MS });
  await page.setViewportSize({ width: 390, height: 844 });
  await card.scrollIntoViewIfNeeded();
  await shoot("shop-offers-prompt-390", { fullPage: false });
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
