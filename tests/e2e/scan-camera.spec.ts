// KI-388: the scanners opened from another page, with the browser's own camera and permission rules. scan.spec.ts
// replaces `getUserMedia`, so it can't see the browser itself refuse the camera: `camera=()` in the Permissions-Policy
// of the page loaded first did that, with no prompt, whatever the person had allowed. Chromium only (its fake camera
// device). Nobody can answer a prompt here, so the permission is given up front, as a tap on "Allow" would.
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

test.skip(({ browserName }) => browserName !== "chromium", "the fake camera device is Chromium's");
test.use({
  channel: "chromium",
  launchOptions: { args: ["--use-fake-device-for-media-stream"] },
  permissions: ["camera"],
  viewport: { width: 390, height: 844 },
});

/** Marks the document, so the test proves the page changed without loading a new one. */
const mark = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { __firstDocument: boolean }).__firstDocument = true;
  });
const sameDocument = (page: Page): Promise<boolean> =>
  page.evaluate(() => "__firstDocument" in window);

for (const { who, from, to } of [
  { who: "customer", from: "/wallet", to: "/scan" },
  { who: "staff", from: "/dashboard", to: "/dashboard/scan" },
] as const) {
  test(`[P5-14] ${who}: open ${from}, tap Scan → the real camera starts with no other step`, async ({
    page,
    signInAs,
    shoot,
  }) => {
    await signInAs(who);
    await page.goto(from);
    await mark(page);
    await page.locator(`nav a[href="${to}"]`).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`${to}$`));
    await expect(page.getByTestId("scanner-view")).toHaveAttribute("data-state", "live");
    await expect
      .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
      .toBeGreaterThan(0);
    expect(await sameDocument(page), "changed page without a reload").toBe(true);
    await expect(page.getByTestId("camera-blocked-sheet")).toHaveCount(0);
    await shoot(`KI-388-${who}-camera-live-390`, { fullPage: false });

    // Leaving the scanner turns the camera off.
    const track = await page
      .locator("video")
      .evaluateHandle((v: HTMLVideoElement) => (v.srcObject as MediaStream).getTracks()[0]);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${from}$`));
    await expect.poll(() => track.evaluate((t) => t?.readyState)).toBe("ended");
  });
}

test("[P5-14] the page says to tap Allow while the browser asks; an Allow after Stop leaves the camera off", async ({
  page,
  signInAs,
  shoot,
}) => {
  await page.addInitScript(() => {
    const real = Object.getOwnPropertyDescriptor(MediaDevices.prototype, "getUserMedia")
      ?.value as MediaDevices["getUserMedia"];
    const w = window as unknown as { __allow: () => void; __track?: MediaStreamTrack };
    // The person hasn't answered the prompt yet; `__allow()` is their tap.
    MediaDevices.prototype.getUserMedia = async function (constraints) {
      await new Promise<void>((resolve) => {
        w.__allow = resolve;
      });
      const stream = await real.call(this, constraints);
      w.__track = stream.getTracks()[0];
      return stream;
    };
  });
  await signInAs("customer");
  await page.goto("/scan");
  await expect(page.getByTestId("scanner-explainer")).toContainText("Tap “Allow”");
  await shoot("KI-388-asking-390", { fullPage: false });
  await page.getByTestId("scanner-stop").click();
  await expect(page.getByTestId("scanner-view")).toHaveAttribute("data-state", "idle");
  await page.evaluate(() => {
    (window as unknown as { __allow: () => void }).__allow();
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __track?: MediaStreamTrack }).__track?.readyState,
      ),
    )
    .toBe("ended");
  await expect(page.getByTestId("scanner-view")).toHaveAttribute("data-state", "idle");
});
