import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page } from "@playwright/test";

// P5-02 step B on the production build (PRODUCT §18 "Update prompt"): a new version of the app waits, says so in a
// toast that never shows during a redeem code, a pending request, a celebration, the approve panel or the member-QR
// scanner, and starts only on a tap, with one reload of the tapped tab. A new version is the same worker under another
// address (the browser treats it as an update); the rules themselves are unit-tested in
// src/features/pwa/update-prompt.test.ts.

test.use({ serviceWorkers: "allow" });

const SHOP = "Brew & Bloom Café";
const NAME = "Aisha Khan"; // makeCustomerProfile's default name
const SERVER_MS = 15_000;

const updateToast = (page: Page) =>
  page
    .getByRole("region", { name: "Notifications" })
    .getByRole("listitem")
    .filter({ hasText: "Update available" });
const updateButton = (page: Page) => updateToast(page).getByRole("button", { name: "Update" });

async function seedShop(
  request: APIRequestContext,
  userId: string,
  over: Record<string, unknown> = {},
): Promise<string> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: SHOP,
      details: true,
      programme: "sample",
      memberUserId: userId,
      member: { purchaseCount: 9, progressGold: 720, lastVisitDaysAgo: 2 },
      ...over,
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { shopId: string }).shopId;
}

/** The page is under the current worker: what an installed app looks like before an update. */
async function install(page: Page, script = "/sw.js"): Promise<void> {
  await page.evaluate(async (url) => {
    await navigator.serviceWorker.register(url, { scope: "/", updateViaCache: "none" });
    await navigator.serviceWorker.ready;
  }, script);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      timeout: SERVER_MS,
    })
    .toBe(true);
}

const waiting = (page: Page): Promise<boolean> =>
  page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration("/"))?.waiting));

/**
 * A new version arrives and waits. From then on the app's own registration of `/sw.js` (the offline warm-up, 1.5 s after
 * each customer page) asks for the new address too: live, both are one address. Otherwise the browser takes `/sw.js` for
 * a newer version still and replaces the waiting one, and a tap in that moment is for a version that is gone (KI-370).
 */
async function arrive(page: Page, script = "/sw.js?v=next"): Promise<void> {
  await page.evaluate(async (url) => {
    const sw = navigator.serviceWorker;
    const register = sw.register.bind(sw);
    sw.register = (address, options) =>
      register(String(address) === "/sw.js" ? url : address, options);
    await register(url, { scope: "/", updateViaCache: "none" });
  }, script);
  await expect.poll(() => waiting(page), { timeout: SERVER_MS }).toBe(true);
}

/** Marks this page load, to tell a reload from staying put. */
const mark = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { stay: boolean }).stay = true;
  });
const stayed = (page: Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as { stay?: boolean }).stay === true);

/** The version waits, and for a moment longer than the toast needs to appear, nothing shows and nothing reloads. */
async function staysQuiet(page: Page): Promise<void> {
  await page.waitForTimeout(1_000);
  expect(await waiting(page)).toBe(true);
  await expect(updateToast(page)).toHaveCount(0);
  expect(await stayed(page)).toBe(true);
}

/** The flow closed: the toast shows, and only its button starts the new version and reloads. */
async function offeredThenApplied(page: Page): Promise<void> {
  await expect(updateToast(page)).toBeVisible({ timeout: SERVER_MS });
  expect(await stayed(page)).toBe(true);
  await updateButton(page).click();
  await expect.poll(() => stayed(page).catch(() => true), { timeout: SERVER_MS }).toBe(false);
}

test("[P5-02] an update waits for a tap: two tabs, one tap, one reload of the tapped tab", async ({
  page,
  context,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  await signInAs("staff");
  await page.goto("/dashboard");
  await install(page);
  const second = await context.newPage();
  await second.goto("/dashboard");
  await expect(second.getByRole("heading", { level: 1 }).first()).toBeAttached();
  await mark(page);
  await mark(second);

  await arrive(page);
  // Each tab loads the prompt's code after its page.
  await expect(updateToast(page)).toBeVisible({ timeout: SERVER_MS });
  await expect(updateToast(second)).toBeVisible({ timeout: SERVER_MS });
  // Longer than an ordinary toast lives.
  await page.waitForTimeout(4_500);
  await expect(updateToast(page)).toBeVisible();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ["Update", "Dismiss"]) {
      const box = await updateToast(page).getByRole("button", { name }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    await shoot(`update-toast-${String(width)}`, { fullPage: false });
  }

  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  await updateButton(page).click();
  await expect.poll(() => loads, { timeout: SERVER_MS }).toBe(1);
  await expect(updateToast(second)).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(loads).toBe(1);
  expect(await stayed(second)).toBe(true);
  expect(await waiting(page)).toBe(false);
  await expect(updateToast(page)).toHaveCount(0);
});

test("[P5-14] a tab still starting up while an update installs offers it too, and its tap applies it (KI-502)", async ({
  page,
  context,
  signInAs,
}) => {
  test.setTimeout(90_000);
  await signInAs("staff");
  await page.goto("/dashboard");
  await install(page);
  const second = await context.newPage();
  // The prompt's first look at the registration, then a main thread busy for longer than the install takes: WebKit
  // never tells this tab what changed in between. The end of that gap is kept, to prove the install fell inside it.
  // 10 s, because the install took 4.1 to 4.7 s on a loaded CI runner (KI-502).
  await second.addInitScript(() => {
    const proto = ServiceWorkerContainer.prototype;
    const ready = Object.getOwnPropertyDescriptor(proto, "ready");
    let asked = false;
    Object.defineProperty(proto, "ready", {
      configurable: true,
      get(this: ServiceWorkerContainer) {
        const answer = ready?.get?.call(this) as Promise<ServiceWorkerRegistration>;
        if (!asked) {
          asked = true;
          localStorage.setItem("test-ready-asked", "1");
          const until = Date.now() + 10_000;
          while (Date.now() < until);
          (window as unknown as { gapEnded: number }).gapEnded = Date.now();
        }
        return answer;
      },
    });
  });
  // Not until "load": the gap can begin before it, and would be over before the update arrives.
  await second.goto("/dashboard", { waitUntil: "commit" });
  await page.waitForFunction(() => localStorage.getItem("test-ready-asked") === "1");
  await arrive(page);
  const waitedAt = Date.now();
  await expect(updateToast(page)).toBeVisible({ timeout: SERVER_MS });
  await expect(second.getByRole("heading", { level: 1 }).first()).toBeAttached({
    timeout: SERVER_MS,
  });
  const gapEnded = await second.evaluate(
    () => (window as unknown as { gapEnded: number }).gapEnded,
  );
  expect(waitedAt, "the update waited before the busy moment ended").toBeLessThan(gapEnded);
  await mark(page);
  await mark(second);
  await offeredThenApplied(second);
  await expect(updateToast(page)).toHaveCount(0);
  expect(await stayed(page)).toBe(true);
});

test.describe("offline", () => {
  // WebKit starts the menu's prefetches about 1.5 s after the load, when networkidle has already settled, so they can
  // meet the cut (harmless: a tap then loads the page). Any other failed request still fails the guard (KI-129).
  test.use({
    guardAllow: [
      /^(?:requestfailed: GET http:\/\/localhost:\d+\/dashboard[^\s?]*\?_rsc=\S+ (?:WebKit encountered an internal error|net::ERR_INTERNET_DISCONNECTED)|console: Failed to load resource: (?:WebKit encountered an internal error|net::ERR_INTERNET_DISCONNECTED))$/,
    ],
  });

  test("[P5-02] an update that arrived before the phone went offline waits for the connection", async ({
    page,
    context,
    signInAs,
  }) => {
    test.setTimeout(60_000);
    await signInAs("staff");
    await page.goto("/dashboard");
    await install(page);
    await mark(page);
    await arrive(page);
    await expect(updateToast(page)).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-monitoring", "loading");
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await expect(updateToast(page)).toHaveCount(0);
    await context.setOffline(false);
    await offeredThenApplied(page);
  });
});

test("[P5-02] no update during a pending request; offered once it is dealt with", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const shopId = await seedShop(page.request, me.userId);
  await page.goto(`/shops/${shopId}`);
  await page.getByTestId("request-points").click();
  await expect(page.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });
  await install(page);
  await mark(page);
  await arrive(page);
  await staysQuiet(page);
  // The member moves on to a page without the request: nothing is in the way there.
  await page.getByRole("link", { name: "Wallet" }).first().click();
  await expect(page).toHaveURL(/\/wallet/);
  await offeredThenApplied(page);
});

test("[P5-02] no update while a redeem code is on screen; offered when it closes", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const shopId = await seedShop(page.request, me.userId, {
    member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2 },
    visits: 1,
  });
  await page.goto(`/vault/${shopId}`);
  await install(page);
  await mark(page);
  await page.getByTestId("reward-redeem").first().click();
  const sheet = page.getByTestId("redeem-sheet");
  await sheet.getByTestId("redeem-button").click();
  await expect(page.getByTestId("redeem-code").first()).toBeVisible({ timeout: SERVER_MS });
  await arrive(page);
  await staysQuiet(page);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await offeredThenApplied(page);
});

test("[P5-02] no update during a celebration; offered when it closes", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  await seedShop(page.request, me.userId, { visits: 1, celebrate: true });
  await page.goto("/wallet");
  await expect(page.getByTestId("celebration")).toBeVisible({ timeout: SERVER_MS });
  await install(page);
  await mark(page);
  await arrive(page);
  await staysQuiet(page);
  await page.getByTestId("celebration-done").click();
  await expect(page.getByTestId("celebration")).toHaveCount(0);
  await offeredThenApplied(page);
});

test("[P5-02] no update while the approve panel is open; offered when it closes", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  test.setTimeout(120_000);
  const member = await newClientContext(browser, baseURL ?? "");
  try {
    const session = await member.request.post("/api/test/session", {
      data: { role: "customer" },
      headers: testApiHeaders(),
    });
    const { userId } = (await session.json()) as { userId: string };
    const shopId = await seedShop(page.request, userId);
    const phone = await member.newPage();
    await phone.goto(`/shops/${shopId}`);
    await phone.getByTestId("request-points").click();
    await expect(phone.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });

    await signInAs("staff", { shopId });
    await page.goto("/dashboard/requests");
    await install(page);
    await mark(page);
    await page.getByRole("button", { name: `Approve ${NAME}` }).click();
    await expect(page.getByTestId("approve-form")).toBeVisible();
    await arrive(page);
    await staysQuiet(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("approve-form")).toHaveCount(0);
    await offeredThenApplied(page);
  } finally {
    await member.close();
  }
});

test("[P5-02] no update while the member-QR scanner is open; offered after leaving it", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  await signInAs("staff");
  await page.goto("/dashboard/scan");
  await expect(page.getByTestId("scanner-start")).toBeVisible();
  await install(page);
  await mark(page);
  await arrive(page);
  await staysQuiet(page);
  await page.getByRole("link", { name: "Requests" }).first().click();
  await expect(page).toHaveURL(/\/dashboard\/requests/);
  await offeredThenApplied(page);
});

test("[P5-02] an installed app on the worker before P5-02 updates to this one and keeps its registration", async ({
  page,
  context,
  browserName,
  signInAs,
}) => {
  test.skip(browserName !== "chromium", "only Chromium lets a test answer for the worker's script");
  test.setTimeout(90_000);
  const before = readFileSync(
    path.join("tests", "e2e", "support", "sw-before-p5-02.js.txt"),
    "utf8",
  );
  let old = true;
  await context.route("**/sw.js", (route) =>
    old
      ? route.fulfill({
          body: before,
          contentType: "application/javascript",
          headers: { "cache-control": "no-cache" },
        })
      : route.continue(),
  );
  await signInAs("staff");
  await page.goto("/dashboard");
  await install(page);
  await expect
    .poll(() => page.evaluate(() => caches.has("moz-shell-v1")), { timeout: SERVER_MS })
    .toBe(true);
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    (window as unknown as { reg: ServiceWorkerRegistration }).reg = reg;
  });
  await mark(page);

  old = false;
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update();
  });
  await expect.poll(() => waiting(page), { timeout: SERVER_MS }).toBe(true);
  // The same registration object: what a push subscription belongs to.
  expect(
    await page.evaluate(
      async () =>
        (await navigator.serviceWorker.ready) ===
        (window as unknown as { reg: ServiceWorkerRegistration }).reg,
    ),
  ).toBe(true);
  await offeredThenApplied(page);
  await expect
    .poll(
      () =>
        page.evaluate(async () => [
          await caches.has("moz-shell-v1"),
          await caches.has("moz-shell-v2"),
        ]),
      { timeout: SERVER_MS },
    )
    .toEqual([false, true]);
});

test("[P5-02] a new version whose files can't all be fetched never installs; the old one keeps serving", async ({
  page,
  context,
  browserName,
  signInAs,
}) => {
  test.skip(
    browserName !== "chromium",
    "only Chromium lets a test answer the worker's own requests",
  );
  test.setTimeout(60_000);
  await signInAs("staff");
  await page.goto("/dashboard");
  await install(page);
  await mark(page);
  await context.route("**/icons/icon-512.png", (route) =>
    route.fulfill({ status: 404, body: "gone" }),
  );
  const ended = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.register("/sw.js?v=broken", {
      scope: "/",
      updateViaCache: "none",
    });
    const worker = reg.installing;
    if (!worker) return "no install";
    return new Promise<string>((resolve) => {
      worker.addEventListener("statechange", () => {
        resolve(worker.state);
      });
    });
  });
  expect(ended).toBe("redundant");
  expect(await waiting(page)).toBe(false);
  await expect(updateToast(page)).toHaveCount(0);
  expect(await stayed(page)).toBe(true);
  expect(
    await page.evaluate(async () => [
      new URL(navigator.serviceWorker.controller?.scriptURL ?? "").search,
      await caches.has("moz-shell-next"),
      Boolean(await (await caches.open("moz-shell-v2")).match("/offline")),
    ]),
  ).toEqual(["", false, true]);
});
