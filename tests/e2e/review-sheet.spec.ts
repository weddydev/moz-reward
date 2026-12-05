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
    // Not confirmed 18+: no review help, whether or not another spec has turned the flag on.
    await expect(sheet.getByTestId("review-help")).toHaveCount(0);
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
    // C-207: Google's link carries neither stars nor words, so the sheet names what is left there.
    await expect(sheet.getByRole("status")).toHaveText(
      `Your words are copied. On Google, choose ${String(stars)} out of 5 stars, paste, then Post.`,
    );
    for (const [width, height] of sizes) {
      if (browserName === "chromium") await page.setViewportSize({ width, height });
      await expect(sheet.getByRole("status")).toBeInViewport({ ratio: 1, ...SETTLE });
      await shoot(`review-google-steps-${String(stars)}-star-${String(width)}`, {
        fullPage: false,
      });
    }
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
  await expect(sheet.getByRole("status")).toHaveText(
    "Copy your words, then open Google: choose 3 out of 5 stars, paste, then Post.",
  );
  await shoot("review-copy-field", { fullPage: false });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

// The stars are one Tab stop ("1 star" before a rating); each arrow press moves the rating by one.
for (const [presses, to] of [
  [1, "2 stars"],
  [4, "5 stars"],
] as const) {
  test(`[P3-01] [J5] keyboard, ${to}: after a send focus stays in the sheet and Tab cycles inside`, async ({
    page,
    signInAs,
  }) => {
    test.setTimeout(60_000);
    const { userId } = await signInAs("customer", { profile: true });
    const shop = await seedShop(page, userId);
    await page.goto(`/s/${shop.shopCode}`);
    await hydrated(page);
    await page.getByTestId("landing-rate").focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    const firstStar = sheet.getByRole("radio", { name: "1 star" });
    await expect(firstStar).toBeEnabled(); // hydrated
    await firstStar.focus();
    for (let i = 0; i < presses; i++) await page.keyboard.press("ArrowRight");
    await expect(sheet.getByRole("radio", { name: to })).toBeChecked();
    const toShop = sheet.getByRole("button", { name: "Send to the shop privately" });
    await toShop.focus();
    await page.keyboard.press("Enter");
    const status = sheet.getByRole("status");
    await expect(status).toHaveText(`Sent to ${shop.name}. Thank you.`, { timeout: SERVER_MS });
    await expect(toShop).toBeDisabled();
    await expect(status).toBeFocused();
    const focusInside = () => sheet.evaluate((el) => el.contains(document.activeElement));
    for (const key of ["Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await focusInside()).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  });
}

async function openSheet(page: Page, userId: string) {
  const allowed = await page.request.post("/api/test/review-help", {
    data: { userId },
    headers: testApiHeaders(),
  });
  expect(allowed.status()).toBe(200);
  const shop = await seedShop(page, userId);
  await page.goto(`/shops/${shop.shopId}?rate=1`);
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  return { shop, sheet, help: sheet.getByTestId("review-help") };
}

test.describe("[P3-02b] review help (one flag for the whole run, so in order)", () => {
  // The admin owner's switch changes the flag every review-sheet spec reads: these never overlap.
  test.describe.configure({ mode: "serial" });

  test("[P3-02b] the admin owner switches review help off and on and sets drafts per customer a day (C-205)", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    await signInAs("admin_owner");
    await page.goto("/admin/content");
    const card = page.getByTestId("review-help-card");
    const state = card.getByTestId("review-help-state");
    const toggle = card.getByRole("switch", { name: "Review help on" });
    // KI-20: act only once React owns the controls.
    await expect(page.locator("[data-hydrating]")).toHaveCount(0);
    await expect(toggle).toBeEnabled();
    if ((await toggle.getAttribute("aria-checked")) !== "true") {
      await toggle.click();
      await expect(state).toHaveText("on", { timeout: SERVER_MS });
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    // The toast and its live-region copy carry the same words.
    await expect(page.getByText("Review help is off.").first()).toBeVisible({ timeout: SERVER_MS });
    await page.reload();
    await expect(state).toHaveText("off");
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(page.getByText("Review help is on.").first()).toBeVisible({ timeout: SERVER_MS });
    await page.reload();
    await expect(state).toHaveText("on");

    const field = card.getByTestId("review-help-per-user");
    await expect(field).toBeEnabled();
    await field.fill("21");
    await card.getByTestId("review-help-save").click();
    await expect(card).toContainText("Enter a whole number from 1 to 20.");
    // A fresh value per run (the E2E database is shared); never below what one help spec uses.
    const perUser = 6 + Math.floor(Math.random() * 15);
    await field.fill(String(perUser));
    await card.getByTestId("review-help-save").click();
    await expect(card.getByTestId("review-help-daily")).toHaveText(
      `${String(perUser)} drafts per customer a day`,
      { timeout: SERVER_MS },
    );
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/admin/content");
      await expect(card.getByTestId("review-help-daily")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await card.scrollIntoViewIfNeeded();
      await shoot(`content-review-help-${String(width)}`, { fullPage: true });
    }
  });

  for (const stars of [1, 5]) {
    test(`[P3-02b] [J5] ${String(stars)} star: review help by keyboard, undo, then send while a draft is slow`, async ({
      page,
      signInAs,
      shoot,
      browserName,
    }) => {
      test.setTimeout(90_000);
      const { userId } = await signInAs("customer", { profile: true });
      const { shop, sheet, help } = await openSheet(page, userId);
      const note = sheet.getByLabel("Add a note (optional)");
      const button = help.getByRole("button", { name: "Help me write it" });
      await expect(button).toBeDisabled();
      await sheet.getByRole("radio", { name: stars === 1 ? "1 star" : "5 stars" }).click();
      await expect(button).toBeDisabled();
      await sheet.getByRole("button", { name: "Long wait" }).click();
      await note.fill("The tea was cold.");
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(note).toHaveValue(
        `${String(stars)} out of 5. The wait was long. The tea was cold.`,
        { timeout: SERVER_MS },
      );
      await expect(help.getByRole("status")).toHaveText(
        "Suggested wording, edit it to make it yours.",
      );
      await expect(help).toContainText("Nothing leaves Moz Rewards.");
      await expect(help).not.toContainText(/\bAI\b/);
      const undo = help.getByRole("button", { name: "Undo the draft" });
      await expect(undo).toBeFocused();
      await shoot(`review-help-${String(stars)}-star`, { fullPage: false });
      const loaded = page.viewportSize();
      const sizes =
        browserName === "chromium" || !loaded ? SIZES : [[loaded.width, loaded.height] as const];
      for (const [width, height] of sizes) {
        if (browserName === "chromium") await page.setViewportSize({ width, height });
        // Past 1024 px the sheet is swapped for the modal (and back), so the button may be replaced mid-scroll.
        await expect(async () => {
          await undo.scrollIntoViewIfNeeded();
          await expect(undo).toBeInViewport({ ratio: 1 });
        }).toPass(SETTLE);
        await shoot(`review-help-${String(stars)}-star-${String(width)}`, { fullPage: false });
      }
      await undo.focus();
      await page.keyboard.press("Enter");
      await expect(note).toHaveValue("The tea was cold.");
      await expect(button).toBeFocused();

      // A draft that never answers holds up neither choice (server actions would queue behind it).
      let asked = false;
      await page.route("**/api/me/review-help", () => {
        asked = true;
      });
      await button.click();
      await expect.poll(() => asked).toBe(true);
      await sheet.getByRole("button", { name: "Send to the shop privately" }).click();
      await expect(sheet.getByTestId("review-actions").getByRole("status")).toHaveText(
        `Sent to ${shop.name}. Thank you.`,
        { timeout: SERVER_MS },
      );
      await expect(help.getByRole("status")).toHaveText("Writing a draft…");
    });
  }

  test.describe("Review help unavailable", () => {
    test.use({ guardAllow: [/503/] });

    test("[P3-02b] [J5] no draft (service unavailable), reduced motion: the note stays and both choices work", async ({
      page,
      signInAs,
      shoot,
    }) => {
      await stubGoogle(page, "allowed");
      await page.emulateMedia({ reducedMotion: "reduce" });
      const { userId } = await signInAs("customer", { profile: true });
      const { shop, sheet, help } = await openSheet(page, userId);
      await sheet.getByRole("radio", { name: "2 stars" }).click();
      // The route answers as it does when the day's counter can't be reached (fails closed).
      await page.route("**/api/me/review-help", (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            ok: false,
            error: {
              code: "UNAVAILABLE",
              message: "We couldn't write a draft. You can type your own.",
            },
          }),
        }),
      );
      const words = "The flat white was lovely";
      await sheet.getByLabel("Add a note (optional)").fill(words);
      await help.getByRole("button", { name: "Help me write it" }).click();
      await expect(help.getByRole("status")).toHaveText(
        "We couldn't write a draft. You can type your own.",
        { timeout: SERVER_MS },
      );
      await shoot("review-help-down", { fullPage: false });
      await expect(sheet.getByLabel("Add a note (optional)")).toHaveValue(words);
      const popup = page.waitForEvent("popup");
      await sheet.getByRole("button", { name: "Post on Google" }).click();
      await (await popup).close();
      await expect(page.locator("html")).toHaveAttribute("data-copied", words);
      await sheet.getByRole("button", { name: "Send to the shop privately" }).click();
      await expect(sheet.getByTestId("review-actions").getByRole("status")).toHaveText(
        `Sent to ${shop.name}. Thank you.`,
        { timeout: SERVER_MS },
      );
    });
  });
});
