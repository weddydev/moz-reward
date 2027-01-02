import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-01 step G2 (screen 11, My listings; journey 9's selling half) on the production build: a customer sells an item
 * with a real photo through the upload pipeline (presigned PUT to MinIO, the image job's own steps via
 * `/api/test/process-uploads`, the owner's streamed preview), the listing waits for review (a new seller's first
 * three), then edits it and deletes it from My listings; a live listing is renewed and marked sold; the 3-active limit
 * shows on the sell page; P4-02: at the daily photo quota the form says so and keeps what was entered. The walls themselves (limits, field rules, photo ownership, versions) are the integration
 * suite's (tests/integration/listings.test.ts, listing-own.test.ts, listing-uploads.test.ts, upload-quota.test.ts).
 */

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/** KI-137: the sell form hydrates after the root does (a streamed segment); its fieldset gate says when it's live. */
const formReady = (page: Page) =>
  expect(page.locator("[data-sell-form]")).not.toHaveAttribute("data-hydrating", {
    timeout: 15_000,
  });

/**
 * KI-206: Playwright's pointer rests at the top left, over the customer rail, which opens on hover from 1024 px to
 * 220 px and covers the Market's left column. Park it at the top right, as a real pointer would be after a click there.
 */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

async function shootAll(page: Page, shoot: (n: string) => Promise<string>, name: string) {
  const start = page.viewportSize();
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    // KI-206: a pointer left over the rail opens it over the page at 1440; park it and let the rail close
    // (its clip-path clips hit-testing too, so the page is under x = 150 again once it has).
    await parkPointer(page);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(document.elementFromPoint(150, 400)?.closest('[data-portal-nav="side"]')),
        ),
      )
      .toBe(false);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`);
  }
  if (start) await page.setViewportSize(start);
  await parkPointer(page);
}

async function adult(page: Page, userId: string): Promise<void> {
  const res = await page.request.post("/api/test/market-adult", {
    data: { userId },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
}

/** The image job for the customer's submitted listing photos (E2E runs no worker); every one comes out ready. */
async function processListingPhotos(page: Page, ownerUserId: string): Promise<void> {
  let results: { status: string }[] = [];
  await expect
    .poll(
      async () => {
        const res = await page.request.post("/api/test/process-uploads", {
          data: { ownerUserId },
          headers: testApiHeaders(),
        });
        expect(res.ok(), "process uploads").toBe(true);
        ({ results } = (await res.json()) as { results: typeof results });
        return results.length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  expect(results).toEqual(results.map(() => expect.objectContaining({ status: "ready" })));
}

const unique = (): string => Math.random().toString(36).slice(2, 8);

test("[J9] [P4-01] a customer sells an item with a photo: it waits for review, then edits and deletes it from My listings", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(150_000);
  const tag = unique();
  const me = await signInAs("customer");
  await adult(page, me.userId);
  await page.goto("/market/sell");
  await hydrated(page);
  await formReady(page);
  await parkPointer(page);
  await expect(page.getByRole("heading", { level: 1, name: "Sell an item" })).toBeVisible();
  await expect(page.getByTestId("sell-active-count")).toHaveText("0 of 3 active listings used");
  await shootAll(page, shoot, "sell-empty");

  // A real photo: presigned PUT to storage, then the image job; the slot shows the owner's preview.
  await page.getByTestId("sell-photo-input").setInputFiles(`${__dirname}/fixtures/shop-cover.jpg`);
  await processListingPhotos(page, me.userId);
  const slot = page.getByTestId("sell-photo");
  await expect(slot).toHaveCount(1, { timeout: 30_000 });
  await expect(slot.getByText("Main")).toBeVisible();
  await expect
    .poll(() => slot.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const src = await slot.locator("img").getAttribute("src");
  expect(src).toMatch(/^\/api\/market\/uploads\/preview\?uploadId=[0-9a-f-]{36}$/);

  // The server's words beside the field: a 71-character title, and the Rules box left unticked.
  await page.getByTestId("sell-title").fill("x".repeat(71));
  await page.getByTestId("sell-description").fill("Solid oak, seats four.\nCollection only.");
  await page.getByTestId("sell-price").fill("45");
  await page.getByTestId("sell-category").selectOption("home");
  await page.getByTestId("sell-phone").fill("07911 123456");
  await page.getByTestId("sell-area").fill("Camden, NW1");
  await page.getByTestId("sell-submit").click();
  await expect(page.getByText("Give it a title of up to 70 characters.")).toBeVisible();
  await expect(page.getByText("Please confirm you have read the Marketplace Rules.")).toBeVisible();
  await page.getByTestId("sell-title").fill(`Oak table ${tag}`);
  await page.getByRole("checkbox", { name: "I agree to the Marketplace Rules" }).check();
  await page.setViewportSize({ width: 1440, height: 900 });
  await parkPointer(page);
  // The desktop's live preview follows the form.
  const preview = page.getByTestId("sell-preview-card");
  await expect(preview).toContainText(`Oak table ${tag}`);
  await expect(preview).toContainText("£45");
  await shootAll(page, shoot, "sell-filled");

  await page.getByTestId("sell-submit").click();
  await expect(page).toHaveURL(/\/market\/mine$/);
  await expect(page.getByText("Your listing is under review.").first()).toBeVisible();
  const row = page.getByTestId("my-listing").filter({ hasText: `Oak table ${tag}` });
  await expect(row.getByTestId("my-listing-state")).toHaveText("Under review");
  await expect(page.getByTestId("sell-active-count")).toHaveText("1 of 3 active listings used");
  await expect
    .poll(() => row.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  // Under review: no renew or mark sold yet.
  await expect(row.getByTestId("my-listing-renew")).toHaveCount(0);
  await expect(row.getByTestId("my-listing-sold")).toHaveCount(0);
  await shootAll(page, shoot, "mine");

  // Not in the Market while it waits for review.
  await page.goto(`/market?q=${tag}`);
  await expect(page.getByTestId("market-empty")).toBeVisible();

  // Edit: the stored values, never the number; the Rules box again.
  await page.goto("/market/mine");
  await hydrated(page);
  await row.getByTestId("my-listing-edit").click();
  await expect(page).toHaveURL(/\/market\/sell\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Edit listing" })).toBeVisible();
  await hydrated(page);
  await expect(page.getByTestId("sell-title")).toHaveValue(`Oak table ${tag}`);
  await expect(page.getByTestId("sell-price")).toHaveValue("45");
  await expect(page.getByTestId("sell-area")).toHaveValue("Camden, NW1");
  await expect(page.getByTestId("sell-phone")).toHaveValue("");
  await expect(page.getByTestId("sell-photo")).toHaveCount(1);
  // The sealed number never reaches the page (its HTML and RSC payload).
  const html = await page.content();
  for (const n of ["07911 123456", "07911123456", "+447911123456", "7911 123456"])
    expect(html).not.toContain(n);
  await shootAll(page, shoot, "sell-edit");
  await page.getByTestId("sell-price").fill("40");
  await page.getByRole("checkbox", { name: "I agree to the Marketplace Rules" }).check();
  await page.getByTestId("sell-submit").click();
  await expect(page).toHaveURL(/\/market\/mine$/);
  await expect(page.getByText("Your changes are saved.").first()).toBeVisible();
  await expect(row).toContainText("£40");

  // Delete asks once; the listing ends and offers nothing more.
  await row.getByTestId("my-listing-delete").click();
  const confirm = page.getByRole("dialog", { name: "Delete this listing?" });
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("my-listing-delete-confirm").click();
  await expect(row.getByTestId("my-listing-state")).toHaveText("Ended");
  await expect(row.getByTestId("my-listing-edit")).toHaveCount(0);
  await expect(page.getByTestId("sell-active-count")).toHaveText("0 of 3 active listings used");
});

test("[P4-01] My listings: renew and mark sold a live listing; with 3 active the sell page says so", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const tag = unique();
  const me = await signInAs("customer");
  await adult(page, me.userId);
  const seeded = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Test customer",
      sellerUserId: me.userId,
      listings: [
        { title: `Lamp ${tag}`, pricePence: 1_500, category: "home" },
        { title: `Chair ${tag}`, pricePence: 2_000, category: "home" },
        { title: `Desk ${tag}`, pricePence: 0, category: "home" },
      ],
    },
    headers: testApiHeaders(),
  });
  expect(seeded.ok()).toBe(true);

  await page.goto("/market/sell");
  await expect(page.getByTestId("sell-full")).toContainText("You have 3 active listings");
  await expect(page.getByTestId("sell-form")).toHaveCount(0);

  await page.goto("/market/mine");
  await hydrated(page);
  await parkPointer(page);
  const lamp = page.getByTestId("my-listing").filter({ hasText: `Lamp ${tag}` });
  await expect(lamp.getByTestId("my-listing-state")).toHaveText("Live");
  await lamp.getByTestId("my-listing-renew").click();
  await expect(
    page.getByText("Renewed: your listing runs for 30 more days.").first(),
  ).toBeVisible();
  const desk = page.getByTestId("my-listing").filter({ hasText: `Desk ${tag}` });
  await expect(desk).toContainText("Free");
  await desk.getByTestId("my-listing-sold").click();
  await expect(desk.getByTestId("my-listing-state")).toHaveText("Sold");
  await expect(page.getByTestId("sell-active-count")).toHaveText("2 of 3 active listings used");

  await page.goto("/market/sell");
  await expect(page.getByTestId("sell-form")).toBeVisible();
});

test("[P4-01] the sell page: a visitor signs in first; an under-18 customer is told why; another seller's listing can't be edited", async ({
  page,
  signInAs,
  request,
}) => {
  const visitor = await request.get("/market/sell", { maxRedirects: 0 });
  expect(visitor.status()).toBe(307);
  expect(visitor.headers().location).toContain("/sign-in");
  const other = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Other Seller",
      listings: [{ title: "Not yours", pricePence: 500, category: "other" }],
    },
    headers: testApiHeaders(),
  });
  const { ids } = (await other.json()) as { ids: string[] };
  await signInAs("customer");
  await page.goto("/market/sell");
  await expect(page.getByTestId("sell-adult")).toContainText("18 or over");
  await expect(page.getByTestId("sell-form")).toHaveCount(0);
  // KI-52: a goto cancels what the page still fetches, and the `after-hydration` chunk is asked for as it hydrates.
  await hydrated(page);
  await page.waitForLoadState("networkidle");
  await page.goto(`/market/sell/${ids[0] ?? ""}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
});

test("[P4-02] at the daily photo limit the sell form says to add more tomorrow, keeping its fields and the photos already added", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("customer");
  await adult(page, me.userId);
  await page.goto("/market/sell");
  await hydrated(page);
  await formReady(page);
  await parkPointer(page);

  // One photo on its way in under the quota, and the title typed.
  await page.getByTestId("sell-photo-input").setInputFiles(`${__dirname}/fixtures/shop-cover.jpg`);
  await processListingPhotos(page, me.userId);
  await expect(page.getByTestId("sell-photo")).toHaveCount(1, { timeout: 30_000 });
  await page.getByTestId("sell-title").fill("Oak table");

  // Today's quota used up (as if 30 photos were added), then the next photo, on the smallest phone.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByTestId("sell-photo-add").scrollIntoViewIfNeeded();
  const preset = await page.request.post("/api/test/market-upload-quota", {
    data: { userId: me.userId, files: 30 },
    headers: testApiHeaders(),
  });
  expect(preset.ok()).toBe(true);
  const issued = page.waitForResponse(
    (r) => r.url().endsWith("/api/market/uploads") && r.request().method() === "POST",
  );
  await page.getByTestId("sell-photo-input").setInputFiles(`${__dirname}/fixtures/shop-cover.jpg`);
  const res = await issued;
  expect(res.status()).toBe(429);
  expect(Number(res.headers()["retry-after"])).toBeGreaterThan(0);
  await expect(page.getByTestId("sell-photo-error")).toHaveText(
    "You've added a lot of photos today. You can add more tomorrow.",
  );
  // The words are in view, not under the floating nav: the point at their centre is the message itself.
  const error = page.getByTestId("sell-photo-error");
  await expect
    .poll(() =>
      error.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.top >= 0 && r.bottom <= innerHeight && hit !== null && el.contains(hit);
      }),
    )
    .toBe(true);
  await expect(page.getByTestId("sell-photo")).toHaveCount(1);
  await expect(page.getByTestId("sell-title")).toHaveValue("Oak table");
  await shootAll(page, shoot, "sell-photo-limit");
});
