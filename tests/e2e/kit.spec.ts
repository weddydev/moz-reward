import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-06 (production build): the shop's QR & NFC kit. The print files say "being prepared" until the worker's
 * files land (`/api/test/kit-pdfs`: stub files at the real keys, since E2E has no worker), then download as PDFs
 * through the shop's own route and a short-lived signed storage URL. A tag shows "No taps yet" until a visit
 * arrives with `src=nfc`; the owner asks for a replacement once (the button goes, the status changes), staff can't.
 * Screenshots at 320, 390 and 1440 (.artifacts/screens/P2-06).
 */

async function testApi(page: Page, action: string, data: object): Promise<unknown> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

const today = (): string =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date());

test.describe("[P2-06] QR & NFC kit", () => {
  // WebKit reports the signed storage GET that turns into a download as a failed navigation ("Provisional
  // navigation canceled.", KI-124); the download completes (asserted below). Only that request, only here.
  test.use({
    guardAllow: [
      /^requestfailed: GET http:\/\/localhost:\d+\/[\w-]+\/kits\/[0-9a-f-]{36}\/(poster|tent)-[0-9a-f]{20}\.pdf\?\S+ (Frame load interrupted|Provisional navigation canceled\.)$/,
    ],
  });
  test("owner: files prepare then download as PDFs; a tap shows its date; one replacement request", async ({
    page,
    signInAs,
    shoot,
    browserName,
    isMobile,
  }) => {
    test.slow(browserName === "webkit" || isMobile, "CPU-rendered WebKit; phone screenshots");
    const { shopId, shopCode } = await signInAs("owner");
    if (!shopId || !shopCode) throw new Error("owner without a shop");
    await testApi(page, "nfc-tag", { shopId });

    await page.goto("/dashboard/kit");
    await expect(page.getByRole("heading", { level: 1, name: "QR & NFC kit" })).toBeVisible();
    await expect(page.getByTestId("kit-shop-code")).toHaveText(shopCode);
    for (const kind of ["poster", "tent"]) {
      await expect(page.getByTestId(`kit-file-${kind}`)).toHaveAttribute("data-state", "preparing");
      await expect(page.getByTestId(`kit-preparing-${kind}`)).toHaveText("Being prepared…");
    }
    await shoot("kit-preparing-1440");

    // The worker's files land; the page's next ask (every 3 s) shows the downloads without a reload.
    expect(await testApi(page, "kit-pdfs", { shopId })).toEqual({ stored: 2 });
    const poster = page.getByTestId("kit-download-poster");
    await expect(poster).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("kit-download-tent")).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), poster.click()]);
    expect(download.suggestedFilename()).toBe("moz-rewards-poster-a5.pdf");

    // The route answers with a 303 to a signed URL for this shop's file (60 s), never the bytes itself.
    const href = (await poster.getAttribute("href")) ?? "";
    expect(href).toBe(`/api/shops/${shopId}/kit/poster`);
    const res = await page.request.get(href, { maxRedirects: 0 });
    expect(res.status()).toBe(303);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
    const signed = res.headers().location ?? "";
    expect(signed).toMatch(new RegExp(`/kits/${shopId}/poster-[0-9a-f]{20}\\.pdf\\?`));
    expect(signed).toMatch(/X-Amz-Expires=60/);
    expect((await page.request.post(href, { maxRedirects: 0 })).status()).toBe(405);

    // The tag: no taps yet; a visit from the tag (src=nfc) stamps today's date.
    const tag = page.getByTestId("kit-tag");
    await expect(tag).toHaveAttribute("data-status", "active");
    await expect(tag.getByTestId("kit-tag-last")).toHaveText("No taps yet");
    expect((await page.request.get(`/s/${shopCode}?src=nfc`)).status()).toBe(200);
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.getByTestId("kit-tag-last").textContent();
        },
        { timeout: 15_000 },
      )
      .toBe(`Last tap: ${today()}`);

    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await shoot(`kit-ready-${String(width)}`, { fullPage: true });
    }
    if (home) await page.setViewportSize(home);

    // Replacement: once; the button goes and the status says so (the database keeps it to one open task).
    await page.getByTestId("kit-tag-replace").click();
    // The toast's text is also announced through its live region: the visible copy is the first.
    await expect(
      page.getByText("Replacement requested. We’ll post you a new tag.").first(),
    ).toBeVisible();
    await expect(tag).toHaveAttribute("data-status", "replacement_requested");
    await expect(tag.getByText("Replacement requested", { exact: true })).toBeVisible();
    await expect(page.getByTestId("kit-tag-replace")).toHaveCount(0);
  });

  test("staff: see and download the kit, without the replacement request", async ({
    page,
    signInAs,
  }) => {
    const { shopId } = await signInAs("staff");
    if (!shopId) throw new Error("staff without a shop");
    await testApi(page, "nfc-tag", { shopId });
    await testApi(page, "kit-pdfs", { shopId });
    await page.goto("/dashboard/kit");
    await expect(page.getByTestId("kit-download-tent")).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("kit-download-tent").click(),
    ]);
    expect(download.suggestedFilename()).toBe("moz-rewards-table-tent-a5.pdf");
    await expect(page.getByTestId("kit-tag")).toBeVisible();
    await expect(page.getByTestId("kit-tag-replace")).toHaveCount(0);
  });

  test("a shop with no tag yet: the empty state", async ({ page, signInAs }) => {
    await signInAs("owner");
    await page.goto("/dashboard/kit");
    await expect(page.getByText("No tag yet")).toBeVisible();
    await expect(page.getByTestId("kit-tag")).toHaveCount(0);
  });
});
