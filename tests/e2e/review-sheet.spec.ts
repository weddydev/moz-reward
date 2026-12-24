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
    await sheet.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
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
  test.setTimeout(90_000); // about 26 s on CI's WebKit (spec-repeat 51374199691)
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
  await sheet.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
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
    // fix-qa-1212 Customer 8: Submit by keyboard, then the choices.
    await sheet.getByTestId("review-submit").focus();
    await page.keyboard.press("Enter");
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
    await sheet.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
    await expect(button).toBeDisabled();
    await sheet.getByRole("button", { name: "Long wait" }).click();
    await note.fill("The tea was cold.");
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(note).toHaveValue(
      `${String(stars)} out of 5. The wait was long. The tea was cold.`,
      { timeout: SERVER_MS },
    );
    await expect(help.getByRole("status")).toHaveText("The draft is in your note.");
    await expect(help.getByTestId("review-help-mark")).toHaveText(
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
    await expect(help.getByTestId("review-help-mark")).toHaveCount(0);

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

test("[P3-02] [J5] help for a member who hasn't confirmed 18+: asked in the sheet, then the help is there", async ({
  page,
  signInAs,
  shoot,
  browserName,
}) => {
  test.setTimeout(90_000);
  // Turns the flag on (and confirms another member, not this one).
  const other = await signInAs("customer", { profile: true });
  const allowed = await page.request.post("/api/test/review-help", {
    data: { userId: other.userId },
    headers: testApiHeaders(),
  });
  expect(allowed.status()).toBe(200);
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  await page.goto(`/shops/${shop.shopId}?rate=1`);
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await sheet.getByRole("radio", { name: "3 stars" }).click();
  await sheet.getByTestId("review-submit").click();
  await sheet.getByLabel("Add a note (optional)").fill("The tea was cold.");
  await expect(sheet.getByTestId("review-help")).toHaveCount(0);
  const loaded = page.viewportSize();
  const sizes =
    browserName === "chromium" || !loaded ? SIZES : [[loaded.width, loaded.height] as const];
  const ask = sheet.getByRole("button", { name: "Confirm your age" });
  for (const [width, height] of sizes) {
    if (browserName === "chromium") await page.setViewportSize({ width, height });
    await expect(async () => {
      await ask.scrollIntoViewIfNeeded();
      await expect(ask).toBeInViewport({ ratio: 1 });
    }).toPass(SETTLE);
    await shoot(`review-help-age-${String(width)}`, { fullPage: false });
  }
  if (loaded) await page.setViewportSize(loaded);
  await ask.click();
  await sheet.getByTestId("age-month").selectOption("3");
  await sheet.getByTestId("age-year").selectOption("1990");
  await shoot("review-help-age-form", { fullPage: false });
  await sheet.getByTestId("age-submit").click();
  await sheet.getByRole("button", { name: "Yes, that's right" }).click();
  await expect(sheet.getByRole("button", { name: "Help me write it" })).toBeEnabled({
    timeout: SERVER_MS,
  });
  await expect(sheet.getByLabel("Add a note (optional)")).toHaveValue("The tea was cold.");
});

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
    await sheet.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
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

test.describe("Review sheet, session ended", () => {
  // WebKit only: saving the feedback for later queues a FeedbackSender retry 3 s on (QUEUE_RETRY_MS), a Server
  // Action POST to the page URL. When `goto("/wallet")` cuts it off, WebKit reports the cancelled fetch as
  // "…/shops/<id>?rate=1 due to access control checks" (KI-64 shape); the sender catches it and keeps the entry,
  // and /wallet sends it (asserted below). Only that request, only here (CI 48173586312).
  test.use({
    guardAllow: [
      /^pageerror: \S*\/shops\/[0-9a-f-]{36}(?:\?rate=1)? due to access control checks\.$/,
    ],
  });

  test("[P3-14] [J5] session ended on Send privately: saved, a Sign in link back here, sent once signed in", async ({
    page,
    signInAs,
    shoot,
    browserName,
  }) => {
    test.setTimeout(90_000);
    const { userId } = await signInAs("customer", { profile: true });
    const shop = await seedShop(page, userId);
    await page.goto(`/s/${shop.shopCode}`);
    await page.getByTestId("landing-rate").click();
    const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    await sheet.getByRole("radio", { name: "2 stars" }).click();
    await sheet.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
    await sheet.getByLabel("Add a note (optional)").fill("Cold coffee today.");
    // The session ends while the sheet is open (P3-A close QA): no cookie on the send.
    const session = await page.context().cookies();
    await page.context().clearCookies();
    const toShop = sheet.getByRole("button", { name: "Send to the shop privately" });
    await toShop.click();
    const status = sheet.getByRole("status");
    await expect(status).toContainText(
      "Please sign in to continue. Your feedback is saved and will be sent once you’re signed in.",
      { timeout: SERVER_MS },
    );
    const signIn = status.getByRole("link", { name: "Sign in" });
    // Back to the page the sheet is on (a member's /s/<code> is their shop page).
    await expect(signIn).toHaveAttribute(
      "href",
      `/sign-in?returnTo=${encodeURIComponent(new URL(page.url()).pathname)}`,
    );
    await expect(toShop).toBeDisabled();
    const loaded = page.viewportSize();
    const sizes =
      browserName === "chromium" || !loaded ? SIZES : [[loaded.width, loaded.height] as const];
    for (const [width, height] of sizes) {
      if (browserName === "chromium") await page.setViewportSize({ width, height });
      await expect(signIn).toBeInViewport({ ratio: 1, ...SETTLE });
      await shoot(`review-signed-out-${String(width)}`, { fullPage: false });
    }
    // Signed in again as the same account: the saved feedback goes, with its own key, once.
    await page.context().addCookies(session);
    await page.goto("/wallet");
    const toasts = page.getByRole("region", { name: "Notifications" }).getByRole("listitem");
    await expect(
      toasts.filter({ hasText: "Your saved feedback was sent to the shop." }),
    ).toHaveCount(1, { timeout: SERVER_MS });
    expect(await page.evaluate(() => localStorage.getItem("moz:feedback-queue:v1"))).toBeNull();
  });
});

test("[P3-14] [J5] a refresh keeps the half-written review; Back closes the sheet and stays on the page", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  await page.goto(`/s/${shop.shopCode}`);
  await page.getByTestId("landing-rate").click();
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  const note = sheet.getByLabel("Add a note (optional)");
  const stars = sheet.getByRole("radio", { name: "4 stars" });
  const chip = sheet.getByRole("button", { name: "Great coffee" });
  await stars.click();
  await chip.click();
  await note.fill("Half a thought");
  await expect(page).toHaveURL(/[?&]rate=1\b/);
  const entries = await page.evaluate(() => window.history.length);

  // FOLLOWUPS #184: the refresh reopens the sheet with what was there, and adds no history entry.
  await page.reload();
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await expect(note).toHaveValue("Half a thought", SETTLE);
  await expect(stars).toBeChecked();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.history.length)).toBe(entries);

  // FOLLOWUPS #185: Back closes the sheet; the page stays, without ?rate=1, and the draft is gone.
  const path = new URL(page.url()).pathname;
  await page.goBack();
  await expect(sheet).toBeHidden(SETTLE);
  expect(new URL(page.url()).pathname).toBe(path);
  await expect(page).not.toHaveURL(/[?&]rate=1\b/);
  await expect(page.getByTestId("shop-rate")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("moz:review-draft:v1"))).toBeNull();

  // Opened again from the page: a fresh sheet, and Back closes it again.
  await page.getByRole("button", { name: "Rate your visit" }).click();
  await expect(sheet).toBeVisible(SETTLE);
  await expect(note).toHaveValue("");
  await page.goBack();
  await expect(sheet).toBeHidden(SETTLE);
  await expect(page.getByTestId("shop-rate")).toBeVisible();
});

test("[P3-14] [J5] from a receipt: a refresh reopens that receipt's sheet with its draft; Back closes it and stays", async ({
  page,
  signInAs,
}) => {
  test.setTimeout(90_000);
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  // Someone else's receipt id (or any unknown one) in the address opens nothing (first: a `goto` after the Back below
  // would cut that Back's RSC fetch, which WebKit reports as a page error, KI-64).
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await page.goto(`/shops/${shop.shopId}?rate=0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8a9b`);
  await hydrated(page);
  await expect(page.getByTestId("shop-rate")).toBeVisible();
  await expect(sheet).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]rate=/);

  const view = page.viewportSize();
  if (view) await page.mouse.move(view.width - 1, 1);
  await page.getByTestId("shop-receipt-open").first().click();
  await page.getByRole("button", { name: "Rate this visit" }).click();
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  const note = sheet.getByLabel("Add a note (optional)");
  const stars = sheet.getByRole("radio", { name: "2 stars" });
  await stars.click();
  await note.fill("About that visit");
  // P3 close review M2: the address names the receipt, so a refresh can reopen its sheet.
  await expect(page).toHaveURL(/[?&]rate=[0-9a-f-]{36}$/);
  const entries = await page.evaluate(() => window.history.length);

  await page.reload();
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await expect(note).toHaveValue("About that visit", SETTLE);
  await expect(stars).toBeChecked();
  expect(await page.evaluate(() => window.history.length)).toBe(entries);

  // Back closes it on the first press and the shop page stays, without ?rate=.
  const path = new URL(page.url()).pathname;
  await page.goBack();
  await expect(sheet).toBeHidden(SETTLE);
  expect(new URL(page.url()).pathname).toBe(path);
  await expect(page).not.toHaveURL(/[?&]rate=/);
  await expect(page.getByTestId("shop-rate")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("moz:review-draft:v1"))).toBeNull();
});

// fix-qa-1212 Visitor 1: a signed-out visitor rates on the shop's own page: stars, chips, Submit, Post on Google with
// no account; "Send to the shop privately" asks them to sign in (back to the shop page's sheet), for every rating.
test("[fix-qa-1212] [J5] a visitor rates without signing in; sending privately asks to sign in", async ({
  page,
  shoot,
}) => {
  test.setTimeout(60_000);
  const name = `Brew & Bloom ${Math.random().toString(36).slice(2, 8)}`;
  const res = await page.request.post("/api/test/shop", {
    data: { status: "active", name, details: true, programme: "sample" },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  const shop = { name, ...((await res.json()) as { shopId: string; shopCode: string }) };
  await stubGoogle(page, "allowed");
  // Nothing a visitor taps or chooses leaves the page: no POST and no Server Action, from the load to the end.
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" || r.headers()["next-action"] !== undefined)
      sent.push(`${r.method()} ${r.url()}`);
  });
  await page.goto(`/s/${shop.shopCode}`);
  await hydrated(page);
  await page.getByTestId("landing-rate").click();
  const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
  await expect(sheet).toBeVisible({ timeout: SERVER_MS });
  await expect(page).toHaveURL(new RegExp(`/s/${shop.shopCode}`));
  await sheet.getByRole("radio", { name: "4 stars" }).click();
  await sheet.getByTestId("review-submit").click();
  await expect(sheet.getByTestId("review-visitor-help")).toContainText("Sign in");
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await shoot(`review-visitor-${String(width)}`, { fullPage: false });
  }

  await sheet.getByRole("button", { name: "Post on Google" }).click();
  await expect(sheet.getByRole("status")).toContainText("choose 4 out of 5 stars", SETTLE);

  await sheet.getByRole("button", { name: "Send to the shop privately" }).click();
  await expect(sheet.getByRole("status")).toContainText(
    `Sign in to send this to ${shop.name} privately.`,
  );
  await expect(sheet.getByTestId("review-visitor-sign-in")).toHaveAttribute(
    "href",
    `/sign-in?returnTo=${encodeURIComponent(`/shops/${shop.shopId}?rate=1`)}`,
  );
  // Nothing about a visitor's rating is kept on the device, and nothing was sent.
  expect(await page.evaluate(() => localStorage.getItem("moz:review-draft:v1"))).toBeNull();
  expect(sent).toEqual([]);
});
