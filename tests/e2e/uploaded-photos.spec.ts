import path from "node:path";
import { watchNetwork } from "./support/quiet";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import { processUploads } from "./support/uploads";
import type { Page } from "@playwright/test";

/**
 * KI-430: a cover the shop really uploaded (sized variants, so a `<picture>`) fills the Wallet card and the shop page's
 * header, as a demo photo does; the offer's own photo fills its card; a cover that can't load leaves the dark ground, an offer's photo
 * the shop's coin.
 */

const PHOTO = path.join(__dirname, "fixtures", "shop-cover.jpg");
/** An image decode on a busy CPU-rendered WebKit (KI-10). */
const LOAD_MS = 30_000;

async function member(page: Page, name: string, memberUserId: string): Promise<string> {
  const res = await page.request.post("/api/test/shop", {
    data: {
      status: "active",
      name,
      details: true,
      programme: "sample",
      memberUserId,
    },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { shopId: string }).shopId;
}

async function choosePhoto(page: Page, button: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId(button).click();
  await (await chooser).setFiles(PHOTO);
  await expect(page.getByTestId("cropper-use")).toBeEnabled({
    timeout: LOAD_MS,
  });
  await page.getByTestId("cropper-use").click();
}

/** The shop's own page, never its loading skeleton (which has the same header box). */
async function openShop(page: Page, shopId: string, name: string): Promise<void> {
  await page.goto(`/shops/${shopId}`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({ timeout: LOAD_MS });
  await expect(page.locator(".m-cover-photo.skeleton")).toHaveCount(0, { timeout: LOAD_MS });
}

/** The photo's box and its card's, before any transform; the photo has been drawn. */
async function expectFills(page: Page, photo: string, box: string): Promise<void> {
  const img = page.locator(`${box} ${photo}`).first();
  await expect(img).toBeVisible({ timeout: LOAD_MS }); // streamed in hidden at first (KI-10)
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
      timeout: LOAD_MS,
    })
    .toBe(true);
  expect(
    await img.evaluate((el: HTMLImageElement) => el.offsetWidth),
    "a laid-out photo",
  ).toBeGreaterThan(0);
  const sizes = await img.evaluate((el: HTMLImageElement, sel) => {
    const card = el.closest<HTMLElement>(sel);
    return {
      uploaded: el.closest("picture") !== null,
      photo: [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight],
      card: [0, 0, card?.clientWidth, card?.clientHeight],
    };
  }, box);
  expect.soft(sizes.uploaded, `${box}: an uploaded photo`).toBe(true);
  expect.soft(sizes.photo, `${box}: the photo fills it`).toEqual(sizes.card);
}

test("[P5-14] an uploaded cover fills the Wallet card and the shop page; a photo that fails leaves the ground (KI-430)", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(300_000); // two uploads through the image job, then each page at two sizes
  const customer = await signInAs("customer");
  const shopId = await member(page, "Uploaded Cover Café", customer.userId);
  const plainId = await member(page, "No Photo Barber", customer.userId);
  const asCustomer = await page.context().cookies();

  await page.context().clearCookies({ name: /session/ });
  await signInAs("owner", { shopId });
  const quiet = watchNetwork(page);
  await page.goto("/dashboard/settings");
  await choosePhoto(page, "settings-cover-change");
  await processUploads(page, shopId);
  await expect(page.locator('[data-part="message"]', { hasText: "Photo updated." })).toBeVisible({
    timeout: LOAD_MS,
  });

  // The saved photo refreshes the page: leaving in the middle fails those requests (KI-49).
  await quiet();
  await page.goto("/dashboard/offers/new");
  await expect(page.getByTestId("offer-editor")).toBeVisible({
    timeout: LOAD_MS,
  });
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );
  await page.getByTestId("offer-title").fill("20% off pastries");
  await page.getByTestId("offer-description").fill("20% off every pastry, all week.");
  await page.getByTestId("banner-upload-input").setInputFiles(PHOTO);
  await page.getByRole("button", { name: "Use photo" }).click();
  await processUploads(page, shopId);
  await expect(page.getByTestId("banner-upload-img")).toBeVisible({
    timeout: LOAD_MS,
  });
  await page.getByTestId("offer-publish").click();
  await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: LOAD_MS });
  await quiet();

  await page.context().clearCookies({ name: /session/ });
  await page.context().addCookies(asCustomer);
  const sizes = [
    [390, 844],
    [1440, 900],
  ] as const;
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto("/wallet");
    await expect(page.getByTestId("wallet-card")).toHaveCount(2, {
      timeout: LOAD_MS,
    });
    await expectFills(page, "img.m-wc-photo", ".m-wcard");
    // The photo takes no room of its own: both names sit at the same height in their cards.
    const tops = await page
      .locator(".m-wcard .m-wc-top")
      .evaluateAll((els) => els.map((el) => (el as HTMLElement).offsetTop));
    expect.soft(tops[1], "the name's place, with a photo and without").toBe(tops[0]);
    await shoot(`wallet-${String(width)}`, { fullPage: false });
    await openShop(page, shopId, "Uploaded Cover Café");
    await expectFills(page, "img.m-cover-photo", ".m-cover");
    await shoot(`shop-${String(width)}`, { fullPage: false });
    const banner = page.locator(".m-feed-card .m-offer-photo img").first();
    await banner.scrollIntoViewIfNeeded();
    await expect
      .poll(() => banner.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
        timeout: LOAD_MS,
      })
      .toBe(true);
    await banner.scrollIntoViewIfNeeded();
    await shoot(`shop-offer-${String(width)}`, { fullPage: false });
  }
  await openShop(page, plainId, "No Photo Barber");
  await expect(page.locator("span.m-cover-photo")).toBeAttached({
    timeout: LOAD_MS,
  });
  await shoot("shop-no-photo-1440", { fullPage: false });

  // Files that are no pictures: the photo's `error`, without a failed request. In a second browser that has never
  // seen the photos: WebKit sometimes shows one from its memory, and then nothing is broken (KI-432).
  const fresh = await newClientContext(browser, baseURL ?? "");
  await fresh.addCookies(asCustomer);
  const broken = await fresh.newPage();
  const errors: string[] = [];
  broken.on("pageerror", (err) => {
    // WebKit reports what a page load cancels, prefetches and the live updates (`WEBKIT_CANCELLED_PREFETCH`, support/test.ts).
    if (!err.message.endsWith(" due to access control checks.")) errors.push(err.message);
  });
  const shot = (name: string): Promise<Buffer> =>
    broken.screenshot({
      path: `.artifacts/screens/P5-14/${name}--${test.info().project.name}.png`,
    });
  await broken.route("**/dev-cdn/public/**", (route) =>
    route.fulfill({ contentType: "image/webp", body: "not a picture" }),
  );
  for (const [width, height] of sizes) {
    await broken.setViewportSize({ width, height });
    await broken.goto("/wallet");
    await expect(broken.locator(".m-wcard .m-photo-fallback")).toHaveCount(2, {
      timeout: LOAD_MS,
    });
    await expect(broken.locator("img.m-wc-photo")).toHaveCount(0);
    await shot(`broken-wallet-${String(width)}`);
    await openShop(broken, shopId, "Uploaded Cover Café");
    await expect(broken.locator("span.m-cover-photo")).toBeAttached({
      timeout: LOAD_MS,
    });
    await expect(broken.locator("img.m-cover-photo")).toHaveCount(0);
    await shot(`broken-shop-${String(width)}`);
    // The offer's own photo: the shop's coin in the same box, never the browser's broken-picture icon.
    const photo = broken.locator(".m-feed-card .m-offer-photo").first();
    await photo.scrollIntoViewIfNeeded(); // a lazy photo is asked for near the screen
    await expect(photo.locator(".m-offer-nophoto")).toBeVisible({ timeout: LOAD_MS });
    await expect(photo.locator("img")).toHaveCount(0);
    const ratio = await photo.evaluate((el: HTMLElement) => el.offsetWidth / el.offsetHeight);
    expect.soft(ratio, "the photo's box is still 16:9").toBeCloseTo(16 / 9, 1);
    const coin = await photo
      .locator(".m-coin")
      .evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]);
    expect.soft(coin, "a round coin, not stretched over the box").toEqual([56, 56]);
    await shot(`broken-shop-offer-${String(width)}`);
  }
  expect(errors, "no script error on the broken photos' pages").toEqual([]);
  await fresh.close();
});
