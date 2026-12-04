import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/** P3-01 (journey 5) on the production build: rate a visit, post on Google, send to the shop privately. */
const SERVER_MS = 15_000;
/** An end state that needs a drawn frame: Linux WebKit can go seconds without one (KI-10). */
const SETTLE = { timeout: 15_000 };
const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

async function seedShop(page: Page, memberUserId: string) {
  const name = `Brew & Bloom ${Math.random().toString(36).slice(2, 8)}`;
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name, details: true, programme: "sample", memberUserId, visits: 1 },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return { name, ...((await res.json()) as { shopId: string; shopCode: string }) };
}

/** Clipboard writes are recorded, or refused as iOS does; Google answers without the network. */
async function stubGoogle(page: Page, clipboard: "allowed" | "denied"): Promise<void> {
  await page
    .context()
    .route("https://search.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }),
    );
  await page.addInitScript((allowed) => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (text: string) => {
          if (!allowed) return Promise.reject(new DOMException("denied", "NotAllowedError"));
          document.documentElement.dataset.copied = text;
          return Promise.resolve();
        },
      },
    });
  }, clipboard === "allowed");
}

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );

for (const stars of [1, 5]) {
  test(`[P3-01] [J5] ${String(stars)} star: post on Google and send to the shop, both`, async ({
    page,
    signInAs,
    shoot,
    browserName,
  }) => {
    test.setTimeout(90_000);
    await stubGoogle(page, "allowed");
    const { userId } = await signInAs("customer", { profile: true });
    const shop = await seedShop(page, userId);
    await page.goto(`/s/${shop.shopCode}`);
    await page.getByTestId("landing-rate").click();
    const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    await sheet.getByRole("radio", { name: stars === 1 ? "1 star" : "5 stars" }).click();
    await sheet.getByRole("button", { name: "Quick service" }).click();
    await sheet.getByLabel("Add a note (optional)").fill("In and out in five minutes.");
    const google = sheet.getByRole("button", { name: "Post on Google" });
    const toShop = sheet.getByRole("button", { name: "Send to the shop privately" });
    // Live resizes on Chromium only: Linux WebKit switches the sheet to the modal seconds late (KI-104). WebKit
    // checks the size it loaded at, a phone (iphone14) and a desktop (webkit).
    const loaded = page.viewportSize();
    const sizes =
      browserName === "chromium" || !loaded ? SIZES : [[loaded.width, loaded.height] as const];
    for (const [width, height] of sizes) {
      if (browserName === "chromium") await page.setViewportSize({ width, height });
      await expect
        .poll(
          () =>
            sheet.evaluate((el) =>
              el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
            ),
          SETTLE,
        )
        .toBe(true);
      await expect(google).toBeInViewport({ ratio: 1, ...SETTLE });
      await expect(toShop).toBeInViewport({ ratio: 1, ...SETTLE });
      // Layout size: the pop-in's scale doesn't change it.
      const size = (el: HTMLElement) => [el.offsetWidth, el.offsetHeight];
      expect(await google.evaluate(size)).toEqual(await toShop.evaluate(size));
      await shoot(`review-${String(stars)}-star-${String(width)}`, { fullPage: false });
    }
    const popup = page.waitForEvent("popup");
    await google.click();
    await expect.poll(async () => (await popup).url()).toContain("writereview?placeid=ChIJ");
    await (await popup).close();
    await expect(page.locator("html")).toHaveAttribute(
      "data-copied",
      "In and out in five minutes.",
    );
    await toShop.click();
    await expect(sheet.getByRole("status")).toHaveText(`Sent to ${shop.name}. Thank you.`, {
      timeout: SERVER_MS,
    });
    await expect(toShop).toBeDisabled();
    await shoot(`review-sent-${String(stars)}-star`, { fullPage: false });
  });
}

test("[P3-01] [J5] from a receipt, clipboard refused: copy field and link; Esc closes", async ({
  page,
  signInAs,
  shoot,
}) => {
  await stubGoogle(page, "denied");
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  await page.goto(`/shops/${shop.shopId}`);
  await hydrated(page);
  // Off the side rail: hovered, it opens over the receipts at 1280 px.
  const view = page.viewportSize();
  if (view) await page.mouse.move(view.width - 1, 1);
  await page.getByTestId("shop-receipt-open").first().click();
  await page.getByRole("button", { name: "Rate this visit" }).click();
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await sheet.getByRole("radio", { name: "3 stars" }).click();
  await sheet.getByLabel("Add a note (optional)").fill("Good tea.");
  await sheet.getByRole("button", { name: "Post on Google" }).click();
  await expect(sheet.getByLabel("Your review")).toHaveValue("Good tea.");
  await expect(sheet.getByRole("link", { name: "Open Google" })).toBeVisible();
  await shoot("review-copy-field", { fullPage: false });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});
