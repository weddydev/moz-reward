import { expect, test, testApiHeaders } from "./support/test";
import type { BrowserContext, Page } from "@playwright/test";

// P5-02 on the production build (plan docs/plans/p5-02.md): the Wallet and the member card offline after one signed-in
// visit, and nothing of one person left for the next. The worker's own rules are unit-tested in src/lib/sw-cache.test.ts;
// the member card's offline rules are in member-card.spec.ts.

test.use({
  serviceWorkers: "allow",
  // As member-card.spec.ts: offline, the worker's own 503 for a snapshot it doesn't hold and the router's prefetches
  // (KI-84, KI-129) are the behaviour under test, not errors.
  guardAllow: [
    /^(?:http5xx: 503 GET http:\/\/localhost:\d+\/api\/me\/(?:member-qr|wallet-snapshot)|requestfailed: GET http:\/\/localhost:\d+\/[^\s?]*\?_rsc=\S+ (?:WebKit encountered an internal error|net::ERR_INTERNET_DISCONNECTED)|console: Failed to load resource: WebKit encountered an internal error)$/,
  ],
});

const PERSONAL = ["moz-card-token", "moz-images-v1", "moz-wallet-snapshot"];

/** The personal caches that hold something. */
const personal = (page: Page): Promise<string[]> =>
  page.evaluate(async (names) => {
    const held: string[] = [];
    for (const name of names) {
      if (!(await caches.has(name))) continue;
      if ((await (await caches.open(name)).keys()).length > 0) held.push(name);
    }
    return held;
  }, PERSONAL);

const SHOP = "Brew & Bloom Café";
/** 60 characters exactly, as in wallet.spec.ts. */
const LONG_NAME = "The Extraordinarily Long-Named Neighbourhood Coffee House Ltd";

/** Shops in the customer's Wallet: without any, the offline page has no Wallet to show and a check proves nothing. */
async function joinShops(page: Page, userId: string): Promise<void> {
  const shops = [
    { name: SHOP, programme: true, member: { purchaseCount: 12, progressGold: 720 } },
    { name: LONG_NAME, programme: true, member: { purchaseCount: 6, progressGold: 500 } },
    {
      name: "Paused Barber",
      status: "suspended",
      programme: true,
      member: { purchaseCount: 1, progressGold: 100 },
    },
  ];
  for (const shop of shops) {
    const res = await page.request.post("/api/test/shop", {
      data: { status: "active", ...shop, memberUserId: userId },
      headers: testApiHeaders(),
    });
    expect(res.ok()).toBe(true);
  }
}

/** One online visit to the Wallet, until the phone has what it needs (the warm-up runs a moment after the page). */
async function visitWallet(page: Page): Promise<void> {
  await page.goto("/wallet");
  await expect
    .poll(() => personal(page), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(["moz-card-token", "moz-wallet-snapshot"]));
  const shell = (): Promise<boolean> =>
    page.evaluate(async () => Boolean(await (await caches.open("moz-shell-v2")).match("/offline")));
  await expect.poll(shell, { timeout: 15_000 }).toBe(true);
}

async function goOffline(page: Page, context: BrowserContext): Promise<void> {
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading");
  await context.setOffline(true);
}

test("[P5-02] one visit to the Wallet is enough: the card and the Wallet show offline", async ({
  page,
  context,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  await joinShops(page, me.userId);
  await visitWallet(page);

  await goOffline(page, context);
  await page.goto("/wallet");
  await expect(page.getByRole("heading", { level: 1, name: "You’re offline" })).toBeVisible();
  await expect(page.getByTestId("member-id")).toBeVisible();
  const shops = page.getByTestId("offline-wallet").getByRole("listitem");
  await expect(shops).toHaveCount(3);
  await expect(shops.nth(0)).toContainText(SHOP);
  await expect(shops.nth(0)).toContainText("720 / 1,000 · Free drink of your choice");
  await expect(shops.nth(0).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "72");
  await expect(shops.nth(1)).toContainText(LONG_NAME);
  await expect(shops.nth(2)).toContainText("Taking a break");
  await expect(page.getByTestId("offline-wallet-asof")).toHaveText(
    /^As of \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d\. 1,320 gold across 3 shops\.$/,
  );
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await shoot(`offline-wallet-${String(width)}`);
  }
  await context.setOffline(false);
});

test("[P5-14] back online on the offline page, a signed-in person's unsent choice is still there, and is sent", async ({
  page,
  context,
  signInAs,
}) => {
  test.setTimeout(90_000);
  await signInAs("customer");
  await visitWallet(page);
  const keys = (): Promise<(string | null)[]> =>
    page.evaluate(() =>
      ["moz:motion", "moz:sound", "moz:prefs-sync"].map((k) => window.localStorage.getItem(k)),
    );
  await expect.poll(async () => (await keys())[2]).toMatch(/^synced:.+/);
  // A choice whose save never arrived.
  await page.evaluate(() => {
    const marker = window.localStorage.getItem("moz:prefs-sync") ?? "";
    window.localStorage.setItem("moz:motion", "reduce");
    window.localStorage.setItem("moz:sound", "off");
    window.localStorage.setItem("moz:prefs-sync", marker.replace("synced", "pending"));
  });
  const unsent = await keys();

  await goOffline(page, context);
  await page.goto("/wallet");
  await expect(page.getByRole("heading", { level: 1, name: "You’re offline" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await context.setOffline(false);
  // The page fetches what it skipped offline; the kept HTML says "signed out", which must clear nothing.
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1_000);
  expect(await keys()).toEqual(unsent);

  await page.goto("/wallet");
  await expect.poll(async () => (await keys())[2], { timeout: 15_000 }).toMatch(/^synced:.+/);
  expect((await keys()).slice(0, 2)).toEqual(["reduce", "off"]);
});

test("[P5-14] /offline signed out asks for no member card; its page still says what to do", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith("/api/me/")) asked.push(pathname);
  });
  await page.goto("/offline");
  await expect(page.getByTestId("offline-no-card")).toContainText(
    "Your member card shows here when you're offline",
  );
  expect(asked).toEqual([]);
  // Back online it looks again, and still asks nothing.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
});

test("[P5-02] signing out leaves nothing of the person on the phone", async ({
  page,
  context,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  await joinShops(page, me.userId);
  await visitWallet(page);
  await page.goto("/me/security");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(await personal(page)).toEqual([]);

  await goOffline(page, context);
  await page.goto("/wallet");
  await expect(page.getByTestId("offline-no-card")).toBeVisible();
  await expect(page.getByTestId("offline-wallet")).toHaveCount(0);
  await context.setOffline(false);
});

test("[P5-02] a second person on the phone never sees the first one's card or Wallet", async ({
  page,
  context,
  signInAs,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("customer");
  await joinShops(page, me.userId);
  await visitWallet(page);
  const ownerOf = (): Promise<string | null> =>
    page.evaluate(async () => {
      if (!(await caches.has("moz-wallet-snapshot"))) return null;
      const hit = await (await caches.open("moz-wallet-snapshot")).match("/api/me/wallet-snapshot");
      return hit ? ((await hit.json()) as { owner: string }).owner : null;
    });
  const first = await ownerOf();
  expect(first).toBeTruthy();

  // The session ends without the button, and someone else signs in.
  await context.clearCookies();
  await signInAs("customer");
  await page.goto("/wallet");
  await expect.poll(ownerOf, { timeout: 20_000 }).not.toBe(first);
  await expect.poll(ownerOf, { timeout: 20_000 }).toBeTruthy();
  expect(await ownerOf()).not.toBe(first);

  await goOffline(page, context);
  await page.goto("/wallet");
  await expect(page.getByTestId("member-id")).toBeVisible();
  await expect(page.getByText(SHOP)).toHaveCount(0);
  await context.setOffline(false);
});

test("[P5-02] a phone that cleared the site's storage loads normally online", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  await signInAs("customer");
  await visitWallet(page);
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
    window.localStorage.clear();
  });
  await visitWallet(page);
  await expect(page.getByRole("heading", { level: 1, name: "Wallet" })).toBeAttached();
});

test.describe("[P5-02] inside an Android app's built-in browser", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A.240905.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36",
  });

  test("[P5-02] sign-in offers the email link and no Google button; the settings point to the inbox", async ({
    page,
    signInAs,
  }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("textbox", { name: /email/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /google/i })).toHaveCount(0);
    await signInAs("customer", { profile: true });
    await page.goto("/notifications/settings");
    const device = page.getByTestId("push-device");
    await expect(device).toHaveAttribute("data-state", "webview");
    await expect(device).toContainText("Everything still arrives in your inbox.");
    await expect(page.getByTestId("push-turn-on")).toHaveCount(0);
  });
});
