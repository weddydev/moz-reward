// KI-388: the scanners opened from another page, with the browser's own camera and permission rules. scan.spec.ts
// replaces `getUserMedia`, so it can't see the browser itself refuse the camera: `camera=()` in the Permissions-Policy
// of the page loaded first did that, with no prompt, whatever the person had allowed. Chromium only (its fake camera
// device). Nobody can answer a prompt here, so the permission is given up front, as a tap on "Allow" would.
import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * The gate's Linux container (`pnpm e2e:linux`) drives a remote browser, which gets no launch arguments and so has no
 * camera device. There the scanner must say "no camera" (it was let ask), never "not allowed". CI's Linux browsers are local.
 */
const NO_DEVICE = Boolean(process.env.PW_WS_ENDPOINT);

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
    await expect(page.getByTestId("scanner-view")).toHaveAttribute(
      "data-state",
      NO_DEVICE ? "unavailable" : "live",
    );
    if (NO_DEVICE) {
      expect(await sameDocument(page), "changed page without a reload").toBe(true);
      return;
    }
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

type Prompt = Window & {
  __allow: () => void;
  __asked: number;
  __track?: MediaStreamTrack | undefined;
};

/** The browser's prompt stays open until `allow()`: the person hasn't answered yet. */
async function unansweredPrompt(page: Page): Promise<void> {
  test.skip(NO_DEVICE, "needs a camera device: runs on this machine's and CI's own browsers");
  await page.addInitScript(() => {
    const w = window as unknown as Prompt;
    const real = Object.getOwnPropertyDescriptor(MediaDevices.prototype, "getUserMedia")
      ?.value as MediaDevices["getUserMedia"];
    w.__asked = 0;
    MediaDevices.prototype.getUserMedia = async function (constraints) {
      w.__asked += 1;
      await new Promise<void>((resolve) => {
        w.__allow = resolve;
      });
      const stream = await real.call(this, constraints);
      w.__track = stream.getTracks()[0];
      return stream;
    };
  });
}
const allow = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as Prompt).__allow();
  });
const track = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => (window as unknown as Prompt).__track?.readyState);
const asked = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as Prompt).__asked);
/** Another app or tab in front, and back. */
const show = (page: Page, state: "hidden" | "visible"): Promise<void> =>
  page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

test("[P5-14] the page says to tap Allow while the browser asks; an Allow after Stop leaves the camera off", async ({
  page,
  signInAs,
  shoot,
}) => {
  await unansweredPrompt(page);
  await signInAs("customer");
  await page.goto("/scan");
  await expect(page.getByTestId("scanner-explainer")).toContainText("Tap “Allow”");
  await shoot("KI-388-asking-390", { fullPage: false });
  await page.getByTestId("scanner-stop").click();
  await expect(page.getByTestId("scanner-view")).toHaveAttribute("data-state", "idle");
  await allow(page);
  await expect.poll(() => track(page)).toBe("ended");
  await expect(page.getByTestId("scanner-view")).toHaveAttribute("data-state", "idle");
});

test("[P5-14] an Allow after leaving the scanner leaves the camera off", async ({
  page,
  signInAs,
}) => {
  await unansweredPrompt(page);
  await signInAs("customer");
  await page.goto("/scan");
  await expect.poll(() => asked(page)).toBe(1);
  await page.locator('nav a[href="/wallet"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/wallet$/);
  await expect(page.getByTestId("scanner-view")).toHaveCount(0);
  await allow(page);
  await expect.poll(() => track(page)).toBe("ended");
});

for (const { who, path } of [
  { who: "customer", path: "/scan" },
  { who: "staff", path: "/dashboard/scan" },
] as const) {
  test(`[P5-14] ${who}: an Allow while another app is in front starts the camera only once the page is back`, async ({
    page,
    signInAs,
  }) => {
    await unansweredPrompt(page);
    await signInAs(who);
    await page.goto(path);
    const view = page.getByTestId("scanner-view");
    await expect.poll(() => asked(page)).toBe(1);
    await show(page, "hidden");
    await allow(page);
    await expect.poll(() => track(page)).toBe("ended");
    await expect(view).toHaveAttribute("data-state", "idle");
    await show(page, "visible");
    await expect.poll(() => asked(page)).toBe(2);
    await allow(page);
    await expect(view).toHaveAttribute("data-state", "live");
    expect(await track(page)).toBe("live");
  });
}
