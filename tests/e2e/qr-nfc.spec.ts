import { randomBytes } from "node:crypto";
import { expect, storeConsent, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P2-14 on the production build (plan docs/phases/P2-14-plan.md §6 E2E): admin support makes a batch of NFC tags for
 * a shop by its code; the worker's `pdf:tag-batch` (run by `/api/test/tag-batch-jobs`, the job's own code with a stub
 * sheet: E2E runs no worker) writes the tags and the batch turns Ready; the sheet route answers 303 to a short-lived
 * signed URL; "Mark shipped" then "Mark active" move the tags. The replacement flow (C-129): the owner asks for a new
 * tag, support marks a spare sent, then replaced, and the request leaves the list; the old tag's URL still lands on
 * the shop. The tag URL `/t/<id>` lands on `/s/<code>?src=nfc`; an unknown or malformed ID is the designed 404 with
 * no shop in it. Screenshots: the admin page at 320 and 1440, the 404 at 320, 390 and 1440 (.artifacts/screens/P2-14).
 * Validation, atomicity, audits and every role's refusal: tests/integration/tag-batches.test.ts and
 * tests/authz/qr-nfc.authz.test.ts.
 */

async function testApi(page: Page, action: string, data: object): Promise<unknown> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  widths: number[],
): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`);
  }
  if (before) await page.setViewportSize(before);
}

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function openQrNfc(page: Page): Promise<void> {
  await page.goto("/admin/qr-nfc");
  await expect(page.getByRole("heading", { level: 1, name: "QR & NFC" })).toBeVisible();
}

/** Makes a batch for one shop through the form; returns its row and id (still generating). */
async function makeBatch(
  page: Page,
  shopCode: string,
  perShop: number,
): Promise<{ row: Locator; batchId: string }> {
  const form = page.getByTestId("new-batch-form");
  await form.getByTestId("new-batch-shops").fill(shopCode);
  await form.getByTestId("new-batch-per-shop").fill(String(perShop));
  await form.getByTestId("new-batch-submit").click();
  await expect(toasts(page)).toContainText(
    `Batch started: ${String(perShop)} ${perShop === 1 ? "tag" : "tags"}.`,
  );
  const row = page.getByTestId("batch-row").filter({ hasText: shopCode });
  await expect(row).toHaveCount(1);
  const batchId = (await row.getAttribute("data-batch-id")) ?? "";
  expect(batchId).toMatch(/^[0-9a-f-]{36}$/);
  return { row, batchId };
}

/** The worker's job for the batch; the page's own refresh (every 3 s) then shows it Ready. */
async function finishBatch(page: Page, row: Locator, batchId: string, tags: number): Promise<void> {
  expect(await testApi(page, "tag-batch-jobs", { batchId })).toEqual({ written: tags });
  await expect(row.getByText("Ready", { exact: true })).toBeVisible({ timeout: 15_000 });
}

test.describe("[P2-14] admin QR & NFC batches", () => {
  test("support makes a batch by shop code → Ready → sheet 303 → mark shipped, then active", async ({
    page,
    signInAs,
    shoot,
    browserName,
    isMobile,
  }) => {
    test.slow(browserName === "webkit" || isMobile, "CPU-rendered WebKit; phone screenshots");
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    await signInAs("admin_support");
    await openQrNfc(page);

    // Validation names the problem (the list is the admin's typing): a duplicate, then an unknown code.
    const form = page.getByTestId("new-batch-form");
    await form.getByTestId("new-batch-shops").fill(`${shopCode}, ${shopCode}`);
    await form.getByTestId("new-batch-submit").click();
    await expect(form).toContainText("List each shop once");
    await form.getByTestId("new-batch-shops").fill("ZZZZZZ");
    await form.getByTestId("new-batch-submit").click();
    await expect(form).toContainText("No shop has the code ZZZZZZ");

    const { row, batchId } = await makeBatch(page, shopCode, 3);
    await expect(row.getByText("Generating…")).toBeVisible();
    // Until the job has run, the sheet isn't there to download.
    const sheet = `/api/admin/tag-batches/${batchId}/sheet`;
    expect((await page.request.get(sheet, { maxRedirects: 0 })).status()).toBe(409);

    await finishBatch(page, row, batchId, 3);
    await expect(row.getByTestId("batch-progress")).toHaveText("3 generated");
    await expect(row.getByTestId("batch-sheet")).toHaveAttribute("href", sheet);
    const res = await page.request.get(sheet, { maxRedirects: 0 });
    expect(res.status()).toBe(303);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    const signed = res.headers().location ?? "";
    expect(signed).toMatch(new RegExp(`/tag-sheets/${batchId}\\.pdf\\?`));
    expect(signed).toMatch(/X-Amz-Expires=60/);

    await shootWidths(page, shoot, "admin-qr-nfc", [320, 1440]);

    await row.getByTestId("batch-ship").click();
    await expect(toasts(page)).toContainText("3 tags marked shipped.");
    await expect(row.getByTestId("batch-progress")).toHaveText("3 shipped");
    await expect(row.getByTestId("batch-ship")).toHaveCount(0);
    await row.getByTestId("batch-activate").click();
    await expect(toasts(page)).toContainText("3 tags marked active.");
    await expect(row.getByTestId("batch-progress")).toHaveText("3 active");
    await expect(row.getByTestId("batch-activate")).toHaveCount(0);
  });

  test("replacement (C-129): owner asks → support marks a spare sent → replaced; the old tag still lands on the shop", async ({
    page,
    signInAs,
    browserName,
    isMobile,
  }) => {
    test.slow(browserName === "webkit" || isMobile, "CPU-rendered WebKit");
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    const tag = (await testApi(page, "nfc-tag", { shopId: owner.shopId })) as { publicId: string };

    await page.goto("/dashboard/kit");
    await page.getByTestId("kit-tag-replace").click();
    await expect(page.getByTestId("kit-tag")).toHaveAttribute(
      "data-status",
      "replacement_requested",
    );

    await signInAs("admin_support");
    await openQrNfc(page);
    const request = page.getByTestId("replacement-row").filter({ hasText: shopCode });
    await expect(request).toHaveCount(1);
    await expect(request.getByText("Replacement requested", { exact: true })).toBeVisible();
    // No spare tag for the shop yet: the row says to make a batch.
    await expect(request.getByTestId("replacement-no-spare")).toBeVisible();

    const { row, batchId } = await makeBatch(page, shopCode, 1);
    await finishBatch(page, row, batchId, 1);
    await expect(request.getByTestId("replacement-spare")).toBeVisible();
    await request.getByTestId("replacement-send").click();
    await expect(toasts(page)).toContainText("Marked sent.");
    await expect(request.getByText("New tag sent", { exact: true })).toBeVisible();
    await expect(request).toContainText("new tag");
    await expect(row.getByTestId("batch-progress")).toHaveText("1 shipped");

    await request.getByTestId("replacement-done").click();
    await expect(toasts(page)).toContainText("Tag replaced.");
    await expect(request).toHaveCount(0);
    await expect(row.getByTestId("batch-progress")).toHaveText("1 active");

    // The retired tag's URL still lands on its shop as an NFC visit.
    const res = await page.request.get(`/t/${tag.publicId}`, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers().location).toBe(`/s/${shopCode}?src=nfc`);
  });

  test("/t/<id> lands on the shop as an NFC visit; an unknown or malformed ID is the designed 404", async ({
    page,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    const tag = (await testApi(page, "nfc-tag", { shopId: owner.shopId })) as { publicId: string };
    // A visitor with no session (the analytics choice stays stored, so no notice sits over the page).
    await page.context().clearCookies();
    await storeConsent(page.context(), baseURL ?? "");

    const res = await page.request.get(`/t/${tag.publicId}`, { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(res.headers().location).toBe(`/s/${shopCode}?src=nfc`);
    expect(res.headers()["cache-control"]).toContain("no-store");
    await page.goto(`/t/${tag.publicId}`);
    await expect(page).toHaveURL(new RegExp(`/s/${shopCode}\\?src=nfc$`));

    // An ID in the right shape that no tag has, and one that isn't an ID at all: the same page, no shop in it.
    for (const id of [randomBytes(10).toString("hex"), "not-a-tag"]) {
      const answer = await page.goto(`/t/${id}`);
      expect(answer?.status()).toBe(404);
      const state = page.locator('[data-page="tag-not-found"]');
      await expect(state.getByRole("heading", { level: 1 })).toHaveText(
        "We don't recognise this tag",
      );
      await expect(state).not.toContainText(shopCode);
      await expect(page.getByRole("link", { name: "Enter a shop code" })).toHaveAttribute(
        "href",
        "/scan",
      );
    }
    await shootWidths(page, shoot, "tag-not-found", [320, 390, 1440]);
  });
});
