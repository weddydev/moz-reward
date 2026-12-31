import { type APIRequestContext, type Page } from "@playwright/test";
import { expect, test, testApiHeaders } from "./support/test";
import { QUEUE_KEY } from "../../src/features/shop/request-queue";

// P1-11 on the production build: "Request points" on the member's shop page (Molten: sparks, label roll,
// toast), the pending state (live, kept across reloads), one request for a double tap, the offline queue (the
// same key sent when back online), the pending state going when the request expires (realtime), and leaving
// with a request open (C-68). Screenshots at 390, 320 and 1440 (.artifacts/screens/P1-11).

const SHOP = "Brew & Bloom Café";
const SENT_TOAST = "Request sent. The shop will approve it shortly.";
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function seedShop(
  request: APIRequestContext,
  userId: string,
  over: Record<string, unknown> = {},
): Promise<{ shopId: string }> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: userId,
      member: { purchaseCount: 5, progressGold: 720 },
      ...over,
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string };
}

async function requestsOf(
  request: APIRequestContext,
  userId: string,
): Promise<Array<{ status: string }>> {
  const res = await request.post("/api/test/point-requests", {
    data: { userId },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { requests: Array<{ status: string }> }).requests;
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("[P1-11] request points: a double tap makes one request; the pending state shows and survives a reload", async ({
  page,
  signInAs,
  shoot,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  await page.goto(`/shops/${shopId}`);

  const button = page.getByTestId("request-points");
  await expect(button).toHaveText(/Request points/);
  // Viewport shots: the button and the pending card sit under the mini vault, and full-page shots of this tall
  // page at 3× (iphone14, Linux WebKit) took the test past 30 s (CI 45640478708).
  await shoot("request-button-390", { fullPage: false });
  await button.dblclick();

  await expect(toasts(page).getByText(SENT_TOAST)).toBeVisible();
  const pending = page.getByTestId("request-pending");
  await expect(pending).toBeVisible();
  await expect(pending).toHaveAttribute("data-status", "pending");
  await expect(pending).toContainText("Request sent");
  // Design review M1 (P1-C close): the taller card rises in where the button was (quiet tier), not a jump.
  expect(await pending.evaluate((el) => getComputedStyle(el).animationName)).toBe("moz-rise");
  await expect(page.getByTestId("request-pending-text")).toHaveText(
    new RegExp(`^Sent at \\d{2}:\\d{2}\\. Staff at ${SHOP} will approve it shortly\\.$`),
  );
  await expect(page.getByTestId("request-points")).toHaveCount(0);
  expect(await requestsOf(page.request, me.userId)).toEqual([
    expect.objectContaining({ status: "pending" }),
  ]);

  await page.reload();
  await expect(page.getByTestId("request-pending")).toBeVisible();
  for (const width of [390, 320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await noHorizontalScroll(page);
    await shoot(`request-pending-${String(width)}`, { fullPage: false });
  }
});

test("[P5-14] a tap before the page is ready isn't lost: the button waits for its script, at full strength", async ({
  page,
  signInAs,
  shoot,
}) => {
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  let release!: () => void;
  const released = new Promise<void>((r) => {
    release = r;
  });
  await page.route(/\/_next\/static\/chunks\/.*\.js(\?.*)?$/, async (route) => {
    await released;
    await route.continue();
  });
  await page.goto(`/shops/${shopId}`, { waitUntil: "commit" });
  const button = page.getByTestId("request-points");
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveCSS("opacity", "1");
  // WebKit's screenshot waits for the held scripts (slow-network.spec).
  if (test.info().project.name === "chromium") {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await shoot(`request-hydrating-${String(width)}`, { fullPage: false });
    }
  }
  const tap = button.click(); // waits until the button is on, as a customer's second look does
  release();
  await tap;
  await expect(page.getByTestId("request-pending")).toBeVisible({ timeout: 15_000 });
  expect(await requestsOf(page.request, me.userId)).toHaveLength(1);
});

test.describe("offline", () => {
  // Going offline is this test's own doing: Next's nav-link prefetches (`?_rsc=`) cut by the switch fail, and
  // WebKit reports each one (CI 45640478708, iphone14). Only those are allowed; one regex (a two-element array
  // in test.use() reads as a [value, options] tuple).
  test.use({
    guardAllow: [
      /^(requestfailed: GET \S+[?&]_rsc=\S+ |console: Failed to load resource: WebKit encountered an internal error$|console: Failed to load resource: net::ERR_INTERNET_DISCONNECTED$)/,
    ],
  });

  test("[P1-11] offline: the tap is queued on the phone and sent with its key when back online", async ({
    page,
    context,
    signInAs,
    shoot,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const me = await signInAs("customer");
    const { shopId } = await seedShop(page.request, me.userId);
    // The offline warm-up's code, asked for 1.5 s after the page: `networkidle` can settle before it (KI-369).
    const warmUp = page.waitForResponse(
      async (r) =>
        r.url().includes("/_next/static/chunks/") &&
        (await r.text().catch(() => "")).includes('"warmOffline"'),
    );
    await page.goto(`/shops/${shopId}`);
    await expect(page.getByTestId("request-points")).toBeVisible();
    // Fully loaded before the network is cut (KI-49: a late chunk or font cut by the switch fails on its own).
    await warmUp;
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading");
    await page.waitForLoadState("networkidle");

    await context.setOffline(true);
    await page.getByTestId("request-points").click();
    await expect(page.getByTestId("request-queued")).toBeVisible();
    await shoot("request-queued-390", { fullPage: false });
    expect(await requestsOf(page.request, me.userId)).toEqual([]);

    await context.setOffline(false);
    await expect(page.getByTestId("request-pending")).toBeVisible();
    await expect(page.getByTestId("request-queued")).toHaveCount(0);
    expect(await requestsOf(page.request, me.userId)).toEqual([
      expect.objectContaining({ status: "pending" }),
    ]);
    // Nothing left in the queue: a later reload sends nothing more.
    await page.reload();
    await expect(page.getByTestId("request-pending")).toBeVisible();
    expect(await requestsOf(page.request, me.userId)).toHaveLength(1);
  });

  test("[P1-11] security review M1 (P1-C close): a tap another account left on the phone is never sent; signing out clears the queue", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const { shopId } = await seedShop(page.request, me.userId);
    const queued = (userId: string) =>
      JSON.stringify([{ userId, shopId, key: crypto.randomUUID(), at: new Date().toISOString() }]);
    // Another account queued a tap for this shop on this phone, and its session ended without the clean-up.
    await page.addInitScript(
      ([k, v]) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem(k, v);
          sessionStorage.setItem("seeded", "1");
        }
      },
      [QUEUE_KEY, queued("someone-else")] as const,
    );
    await page.goto(`/shops/${shopId}`);
    // The sender ran on load (online): it sent nothing, and the page shows no queued tap for this account.
    await expect(page.getByTestId("request-points")).toBeVisible();
    await expect(page.getByTestId("request-queued")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    expect(await requestsOf(page.request, me.userId)).toEqual([]);
    // Nor is it left on the phone (security review re-check: the sender keeps only this account's taps).
    expect(await page.evaluate((k) => localStorage.getItem(k), QUEUE_KEY)).toBeNull();

    // This account's own tap still in the queue at sign-out goes with the session.
    await page.goto("/me/security");
    await page.evaluate(
      ([k, v]) => {
        localStorage.setItem(k, v);
      },
      [QUEUE_KEY, queued(me.userId)] as const,
    );
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    expect(await page.evaluate((k) => localStorage.getItem(k), QUEUE_KEY)).toBeNull();
  });
});

test("[P1-11] no button where the server would refuse: no programme yet, or a suspended shop", async ({
  page,
  signInAs,
}) => {
  const me = await signInAs("customer");
  const none = await seedShop(page.request, me.userId, { programme: false });
  await page.goto(`/shops/${none.shopId}`);
  await expect(page.getByTestId("shop-vault")).toContainText("hasn’t set up its rewards yet");
  await expect(page.getByTestId("request-points")).toHaveCount(0);

  const paused = await seedShop(page.request, me.userId, { status: "suspended" });
  await page.goto(`/shops/${paused.shopId}`);
  // As the P1-09 spec checks it (toBeVisible flaked on Linux WebKit iphone14 mid-transition, CI 45640478708).
  await expect(page.getByTestId("shop-availability")).toContainText("taking a break");
  await expect(page.getByTestId("request-points")).toHaveCount(0);
});

test("[P1-11] C-68: leaving with a request open cancels it; the shop page then offers to join again", async ({
  page,
  signInAs,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  await page.goto(`/shops/${shopId}`);
  await page.getByTestId("request-points").click();
  await expect(page.getByTestId("request-pending")).toBeVisible();

  await page.getByTestId("shop-leave").click();
  await page
    .getByRole("dialog", { name: `Leave ${SHOP}?` })
    .getByTestId("shop-leave-confirm")
    .click();
  await expect(page).toHaveURL("/wallet");
  await page.waitForLoadState("networkidle");
  expect(await requestsOf(page.request, me.userId)).toEqual([
    expect.objectContaining({ status: "cancelled" }),
  ]);
  await page.goto(`/shops/${shopId}`);
  await expect(page.getByTestId("shop-join")).toBeVisible();
  await expect(page.getByTestId("request-points")).toHaveCount(0);
});

test.describe("live updates", () => {
  test.use({ realtime: true });

  test("[P1-11] the pending state goes by itself when the request expires (realtime)", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const { shopId } = await seedShop(page.request, me.userId);
    await page.goto(`/shops/${shopId}`);
    await expect(page.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");
    await page.getByTestId("request-points").click();
    await expect(page.getByTestId("request-pending")).toBeVisible();

    const res = await page.request.post("/api/test/expire-request", {
      data: { userId: me.userId, shopId },
      headers: testApiHeaders(),
    });
    expect(await res.json()).toEqual({ expired: 1 });
    // No reload: the stream's hint refreshes the page.
    await expect(page.getByTestId("request-pending")).toHaveCount(0);
    await expect(page.getByTestId("request-points")).toBeVisible();
    expect(await requestsOf(page.request, me.userId)).toEqual([
      expect.objectContaining({ status: "expired" }),
    ]);
  });
});
