import { clientHeaders, expect, newClientContext, test, testApiHeaders } from "./support/test";
import { processUploads } from "./support/uploads";
import type { Locator, Page } from "@playwright/test";

/**
 * P3-04 on the production build (Chromium + WebKit): offers and Daily Drops made by the owner (template banner
 * rendered on the server, own upload through the pipeline), one Drop per UK day, End early, Re-post of yesterday's
 * Drop, the staff permission, the plan wall (C-137) and a rejected upload that keeps the form. E2E runs no worker:
 * `/api/test/offer-banner-jobs` runs the banner job's own steps (the real SVG and raster, in the web process) (DECISIONS 4 Dec "P3-04 step E"),
 * `/api/test/process-uploads` the photo job. The rules behind each step (UK days, DST, limits) are the integration
 * suite's (tests/integration/offers.test.ts, injected clock).
 */

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

const DROP_TAKEN =
  "You've already posted today's Daily Drop. The next one can go up after midnight.";
const NO_PERMISSION = "Ask the shop's owner to let you manage offers.";
const LAPSED = "Your plan has lapsed, so this is paused. Renew your plan to switch it back on.";

async function testApi<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

/**
 * The worker's banner job for the shop's renders: asks until the render the page just requested exists (Publish
 * renders first, then waits for it), and expects every one to come out ready.
 */
async function renderBanners(page: Page, shopId: string): Promise<void> {
  let results: { status: string }[] = [];
  await expect
    .poll(
      async () => {
        ({ results } = await testApi<{ results: typeof results }>(page, "offer-banner-jobs", {
          shopId,
        }));
        return results.length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  expect(results).toEqual(results.map(() => expect.objectContaining({ status: "ready" })));
}

async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );
}

/**
 * The editor's segment streams in hidden and is revealed on a rendering update, which Linux WebKit can hold back for
 * ~6 s after a load (KI-10; CI 47229407540 iphone14: "hidden" for the whole 5 s). The form itself is disabled and
 * marked `data-hydrating` until React owns it (KI-137), so `hydrated()` covers the segment too.
 */
async function openNew(page: Page): Promise<void> {
  await page.goto("/dashboard/offers/new");
  await expect(page.getByTestId("offer-editor")).toBeVisible({ timeout: 15_000 });
  await hydrated(page);
}

async function fillDetails(page: Page, title: string, description: string): Promise<void> {
  await page.getByTestId("offer-title").fill(title);
  await page.getByTestId("offer-description").fill(description);
}

/** Publish with a template banner: the page renders it, the job makes it ready, the page publishes. */
async function publishWithTemplate(page: Page, shopId: string): Promise<void> {
  await page.getByTestId("offer-publish").click();
  await renderBanners(page, shopId);
  await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: 30_000 });
}

/**
 * The live preview shows the banner: beside the form from 1024 px, in the "Preview" sheet on a phone (the aside is
 * hidden there), which is opened, checked and closed again.
 */
async function expectPreviewBanner(page: Page): Promise<void> {
  const open = page.getByTestId("offer-preview-open");
  if (await open.isVisible()) {
    await open.click();
    await expect(
      page.getByRole("dialog").getByTestId("offer-preview").locator(".m-offer-banner img"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return;
  }
  await expect(
    page
      .locator('aside[aria-label="Live preview"]')
      .getByTestId("offer-preview")
      .locator(".m-offer-banner img"),
  ).toBeVisible();
}

/**
 * The list thumbnail shows the banner's art and words, not a flat box (P3-14 Demo 4: the stub raster was one dark
 * colour, so the owner's list showed a near-black rectangle). The middle of the drawn image must vary in colour.
 */
async function expectBannerArt(img: Locator): Promise<void> {
  await img.scrollIntoViewIfNeeded(); // a lazy image below the fold isn't fetched (KI-334)
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
      timeout: 15_000,
    })
    .toBe(true);
  const { default: sharp } = await import("sharp");
  const shot = sharp(await img.screenshot());
  const { width, height } = await shot.metadata();
  const middle = await shot
    .extract({
      left: Math.round(width * 0.15),
      top: Math.round(height * 0.15),
      width: Math.round(width * 0.7),
      height: Math.round(height * 0.7),
    })
    .png()
    .toBuffer();
  const { channels } = await sharp(middle).stats(); // stats() reads its input, not the pipeline's output
  const spread = Math.max(...channels.slice(0, 3).map((c) => c.stdev));
  expect(spread, "the thumbnail's pixels vary (art, not a flat box)").toBeGreaterThan(12);
}

const dropRadio = (page: Page) => page.getByRole("radio", { name: /Daily Drop/ });
const rows = (page: Page) => page.getByTestId("offer-row");

test("[P3-04] the owner posts a Daily Drop with a template banner; a second Drop the same UK day is refused", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("owner");
  const shopId = me.shopId ?? "";

  await page.goto("/dashboard/offers");
  await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByTestId("offers-repost")).toHaveCount(0); // nothing yesterday

  // A second editor, opened before the first Drop exists, for the server's refusal below.
  const late = await page.context().newPage();
  try {
    await openNew(late);
    await expect(dropRadio(late)).toBeEnabled();

    await openNew(page);
    await dropRadio(page).click();
    await expect(page.getByTestId("offer-drop-times")).toBeVisible();
    await fillDetails(page, "Free cookie today", "A free cookie with any hot drink, today only.");
    await page.getByTestId("banner-headline").fill("Free cookie");
    await page.getByTestId("banner-subtext").fill("with any hot drink");
    await expectPreviewBanner(page);
    await shoot("drop-create");
    // Demo fix, 23 Dec: "Tell your members" is on by default, and the toast says who gets it.
    await expect(page.getByTestId("offer-notify").getByRole("switch")).toBeChecked();
    await publishWithTemplate(page, shopId);
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText(/^Published\. Members who said yes to your offers /),
    ).toBeVisible();

    const drop = rows(page).filter({ hasText: "Free cookie today" });
    await expect(drop).toHaveCount(1);
    await expect(drop).toContainText("Live");
    await expect(drop).toContainText("Daily Drop");
    await expect(drop.locator("img")).toHaveAttribute("src", /\/public\/.+\.(webp|avif)$/);
    await expectBannerArt(drop.locator("img"));
    await shoot("drop-live");

    // The form now offers no Drop: the type card says why.
    await openNew(page);
    await expect(dropRadio(page)).toBeDisabled();
    await expect(page.getByTestId("offer-type")).toContainText("Next one after midnight");

    // The stale editor still offers it: the database refuses the second Drop with the friendly words.
    await dropRadio(late).click();
    await fillDetails(late, "Second drop", "Another drop the same day.");
    await late.getByTestId("banner-headline").fill("Second drop");
    await late.getByTestId("offer-publish").click();
    await renderBanners(late, shopId);
    await expect(late.getByTestId("offer-form-error")).toHaveText(DROP_TAKEN, { timeout: 30_000 });
    await expect(late.getByTestId("offer-title")).toHaveValue("Second drop");
  } finally {
    await late.close();
  }
  await page.goto("/dashboard/offers");
  await expect(rows(page)).toHaveCount(1);
});

test("[P3-04] a shop offer with the owner's own banner photo, then End early", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("owner");
  const shopId = me.shopId ?? "";
  await openNew(page);
  await fillDetails(page, "20% off pastries", "20% off every pastry, all week.");
  await page
    .getByTestId("banner-upload-input")
    .setInputFiles(`${__dirname}/fixtures/shop-cover.jpg`);
  await page.getByRole("button", { name: "Use photo" }).click();
  await processUploads(page, shopId);
  await expect(page.getByTestId("banner-upload-img")).toBeVisible({ timeout: 30_000 });
  await expectPreviewBanner(page);
  await page.getByTestId("offer-publish").click();
  await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: 30_000 });
  const offer = rows(page).filter({ hasText: "20% off pastries" });
  await expect(offer).toContainText("Live");
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`offers-list-${String(w)}`);
  }

  // A live offer published with "start now" can be edited: its start keeps its seconds (P3-B close H1).
  await offer.getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Edit offer" })).toBeVisible();
  await hydrated(page);
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await shoot(`offer-edit-${String(w)}`);
  }
  await page.getByTestId("offer-title").fill("25% off pastries");
  await page.getByTestId("offer-publish").click();
  await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: 30_000 });
  await expect(rows(page)).toContainText("25% off pastries");

  // End early: confirm, then it moves to Ended and can no longer be changed.
  await rows(page).getByTestId("offer-end-early").click();
  await page.getByTestId("offer-end-confirm").click();
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("tab", { name: /Ended/ }).click();
  await expect(rows(page).filter({ hasText: "25% off pastries" })).toContainText("Ended");
  await rows(page).getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Offer" })).toBeVisible();
  await expect(page.getByTestId("offer-read-only")).toContainText(
    "This offer has ended, so it can't be changed.",
  );
  await expect(page.getByTestId("offer-end-early")).toHaveCount(0);
});

test("[P3-04] Re-post: yesterday's Drop is offered again, the copy goes live today and the card goes", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("owner");
  const shopId = me.shopId ?? "";
  const yesterday = await testApi<{ offerId: string; title: string }>(
    page,
    "offer-drop-yesterday",
    { shopId, userId: me.userId },
  );
  await page.goto("/dashboard/offers");
  await expect(page.getByTestId("offers-repost")).toContainText(yesterday.title);
  await page.getByTestId("offers-repost-open").click();
  await expect(page.getByRole("heading", { level: 1, name: "Re-post Daily Drop" })).toBeVisible();
  await hydrated(page);
  await expect(page.getByTestId("offer-title")).toHaveValue(yesterday.title);
  await expect(dropRadio(page)).toBeChecked();
  // Same banner (already made): publishing renders nothing new.
  await page.getByTestId("offer-publish").click();
  await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: 30_000 });
  const today = rows(page).filter({ hasText: yesterday.title });
  await expect(today).toHaveCount(1);
  await expect(today).toContainText("Live");
  await expect(page.getByTestId("offers-repost")).toHaveCount(0);
  expect(
    (await testApi<{ results: unknown[] }>(page, "offer-banner-jobs", { shopId })).results,
  ).toEqual([]);
});

test("[P3-04] staff need the owner's permission: off → read-only and refused; on → they post an offer", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  test.setTimeout(120_000);
  const owner = await signInAs("owner");
  const shopId = owner.shopId ?? "";
  // The staff member on their own device.
  const context = await newClientContext(browser, baseURL ?? "", {
    extraHTTPHeaders: { ...clientHeaders(), "x-moz-e2e-realtime": "off" },
  });
  try {
    const res = await context.request.post("/api/test/session", {
      data: { role: "staff", shopId },
      headers: testApiHeaders(),
    });
    expect(res.status(), "staff session").toBe(200);
    const staff = await context.newPage();
    await staff.goto("/dashboard/offers");
    await expect(staff.getByTestId("offers-read-only")).toBeVisible();
    await expect(staff.getByTestId("offers-new")).toHaveCount(0);
    await openNew(staff);
    await expect(staff.getByTestId("offer-read-only")).toHaveText(NO_PERMISSION);
    await expect(staff.getByTestId("offer-title")).toHaveCount(0);

    // The owner turns "Can manage offers" on for them.
    await page.goto("/dashboard/staff");
    await hydrated(page);
    const member = page.getByTestId("staff-member").filter({ hasNot: page.getByText("(you)") });
    const limits = member.getByTestId("staff-member-limits");
    await expect(limits).toContainText("Can't manage offers");
    await member.getByTestId("staff-edit").click();
    const allow = page.getByRole("switch", { name: "Can manage offers" });
    await expect(allow).toHaveAttribute("aria-checked", "false");
    await allow.click();
    await expect(allow).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("staff-edit-save").click();
    await expect(limits).toContainText("· Can manage offers");

    // Their next page load reads the permission fresh: they can post.
    await staff.goto("/dashboard/offers");
    await expect(staff.getByTestId("offers-new")).toBeVisible();
    await openNew(staff);
    await fillDetails(staff, "Staff special", "Half-price brownie, the team's pick.");
    await publishWithTemplate(staff, shopId);
    await expect(rows(staff).filter({ hasText: "Staff special" })).toContainText("Live");
  } finally {
    await context.close();
  }
});

test("[P3-04] C-137: a restricted plan locks the offer form with the reason; End early stays", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const me = await signInAs("owner");
  const shopId = me.shopId ?? "";
  await openNew(page);
  await fillDetails(page, "Before the lapse", "Posted while the plan was active.");
  // Demo fix, 23 Dec: switched off, the toast says nobody was told.
  const notify = page.getByTestId("offer-notify").getByRole("switch");
  await notify.click();
  await expect(notify).not.toBeChecked();
  await publishWithTemplate(page, shopId);
  await expect(
    page
      .getByRole("region", { name: "Notifications" })
      .getByText("Published. Your members weren't told."),
  ).toBeVisible();

  const res = await page.request.post("/api/test/shop-plan", {
    data: { shopId, expiresInDays: -10 },
    headers: testApiHeaders(),
  });
  expect(res.status(), "shop-plan").toBe(200);
  await page.goto("/dashboard/offers");
  await expect(page.getByTestId("plan-lock")).toContainText(LAPSED);
  await expect(page.getByTestId("offers-new")).toHaveCount(0);

  // The form: every control disabled inside the plan lock, no Save or Publish, the reason on top.
  await openNew(page);
  await expect(page.getByTestId("plan-lock")).toContainText(LAPSED);
  await expect(page.locator("fieldset[data-plan-locked]")).toHaveCount(1);
  await expect(page.getByTestId("offer-title")).toBeDisabled();
  await expect(page.getByTestId("banner-headline")).toBeDisabled();
  await expect(dropRadio(page)).toBeDisabled();
  await expect(page.getByTestId("offer-publish")).toHaveCount(0);
  await expect(page.getByTestId("offer-save-draft")).toHaveCount(0);
  await shoot("offer-restricted");

  // Stopping an offer never adds exposure: End early still works while restricted.
  await page.goto("/dashboard/offers");
  const live = rows(page).filter({ hasText: "Before the lapse" });
  await live.getByTestId("offer-end-early").click();
  await page.getByTestId("offer-end-confirm").click();
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("tab", { name: /Ended/ }).click();
  await expect(rows(page).filter({ hasText: "Before the lapse" })).toContainText("Ended");
});

test("[P3-04] an upload the pipeline rejects shows why on the tile and keeps every field", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("owner");
  const shopId = me.shopId ?? "";
  await openNew(page);
  await fillDetails(page, "Kept title", "Kept description, typed before the upload.");
  await page.getByTestId("offer-terms").fill("One per visit.");
  // Named and typed as a JPEG, but not one: the browser can't decode it, so it goes up as it is.
  await page.getByTestId("banner-upload-input").setInputFiles({
    name: "banner.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from("not really a jpeg ".repeat(64)),
  });
  let results: { status: string; reason?: string }[] = [];
  await expect
    .poll(
      async () => {
        ({ results } = await testApi<{ results: typeof results }>(page, "process-uploads", {
          shopId,
        }));
        return results.length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  expect(results).toEqual([expect.objectContaining({ status: "rejected" })]);
  await expect(page.getByTestId("banner-upload-error")).toContainText(
    "That file isn't the kind of image its name says.",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("offer-title")).toHaveValue("Kept title");
  await expect(page.getByTestId("offer-description")).toHaveValue(
    "Kept description, typed before the upload.",
  );
  await expect(page.getByTestId("offer-terms")).toHaveValue("One per visit.");
  await expect(page.getByTestId("banner-upload-img")).toHaveCount(0);
});
