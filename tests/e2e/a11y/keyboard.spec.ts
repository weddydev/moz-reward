import { Keys } from "./focus-checks";
import { relay } from "../support/relay";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "../support/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/**
 * P5-09 step B on the production build: the critical journeys with the keyboard alone (TESTING §3: 1, 2 with the staff
 * approve flow, 3, 5, 6 and 12). Every Tab stop on the way must show its focus and sit clear of fixed bars
 * (`focus-checks.ts`); any pointer event fails the test. What each journey stores and refuses is its own spec's.
 *
 * On pixel7 (set to 390 wide) and desktop1440: Tab order and focus come from the DOM and the app, and Safari's Tab
 * skips links unless the person turns that on, so WebKit would test its setting.
 */
test.use({ realtime: true });
const SERVER_MS = 15_000;
const SIZES: Readonly<Record<string, { width: number; height: number }>> = {
  pixel7: { width: 390, height: 844 },
  desktop1440: { width: 1440, height: 900 },
};
const NAME = "Aisha Khan"; // makeCustomerProfile's default name

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

const seedShop = async (
  page: Page,
  over: Record<string, unknown> = {},
): Promise<{ shopId: string; shopCode: string; name: string }> => {
  const name = `Brew & Bloom ${unique()}`;
  const shop = await post<{ shopId: string; shopCode: string }>(page, "shop", {
    status: "active",
    name,
    details: true,
    programme: "sample",
    ...over,
  });
  return { ...shop, name };
};

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
    undefined,
    { timeout: SERVER_MS },
  );
}

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await ready(page);
}

/** Another person's browser at the same size, signed in, keyboard only. */
async function other(
  browser: Browser,
  baseURL: string | undefined,
  page: Page,
  data: Record<string, unknown>,
): Promise<{ context: BrowserContext; keys: Keys; userId: string }> {
  const context = await newClientContext(browser, baseURL ?? "", {
    viewport: page.viewportSize(),
  });
  const res = await context.request.post("/api/test/session", { data, headers: testApiHeaders() });
  expect(res.status(), "test session").toBe(200);
  const { userId } = (await res.json()) as { userId: string };
  return { context, keys: await Keys.arm(await context.newPage()), userId };
}

/** The six characters on screen, from the digits' accessible name. */
async function codeOn(page: Page, testId: string, label: string): Promise<string> {
  const digits = page.getByTestId(testId).getByRole("img");
  await expect(digits).toHaveAttribute("aria-label", new RegExp(`^${label}( \\w){6}$`), {
    timeout: SERVER_MS,
  });
  return ((await digits.getAttribute("aria-label")) ?? "").replace(label, "").replace(/\s/g, "");
}

test.describe("[P5-09] keyboard only", () => {
  // Every Tab on the way is checked, on two people's browsers in some journeys.
  test.describe.configure({ timeout: 150_000 });

  test.beforeEach(async ({ page }, info) => {
    const size = SIZES[info.project.name];
    test.skip(!size, "the journeys' two sizes run on pixel7 (390) and desktop1440");
    if (size) await page.setViewportSize(size);
  });

  test("[J1] scan, sign in by email, a refused then a filled profile, joined", async ({
    page,
    mail,
    shoot,
  }) => {
    const keys = await Keys.arm(page);
    const shop = await seedShop(page);
    await open(page, `/s/${shop.shopCode}?src=qr`);
    await expect(page.getByTestId("gilded-gate")).toBeHidden({ timeout: SERVER_MS });
    await keys.enter(page.getByTestId("landing-collect"));
    await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
    await ready(page);
    await expect(page.getByRole("heading", { level: 1 }), "the next page's name").toBeFocused();

    const email = uniqueEmail("e2e-keys");
    const field = page.getByLabel("Email");
    await keys.enter(page.getByRole("button", { name: "Email me a sign-in link" }));
    await expect(field, "the refused form gives focus to the field to fix").toBeFocused();
    await page.keyboard.type(email);
    await shoot("focus-field", { fullPage: false });
    await keys.press("Enter");
    await expect(page.getByText("Check your email")).toBeVisible({ timeout: SERVER_MS });
    await keys.keptFocus("the email is on its way");
    await open(page, mail.firstLink((await mail.latestTo(email)).text) ?? "");
    await keys.enter(page.getByRole("button", { name: "Sign in" }));

    const sheet = page.getByRole("dialog", { name: `Join ${shop.name}` });
    await expect(sheet).toBeVisible({ timeout: SERVER_MS });
    await ready(page);
    await keys.enter(sheet.getByTestId("join-submit"));
    const name = sheet.getByLabel("Full name");
    await expect(name).toBeFocused();
    await page.keyboard.type("Asha Patel");
    await keys.type(sheet.getByLabel("UK mobile number"), "07400 123456");
    await keys.type(sheet.getByLabel("Day"), "14");
    await keys.type(sheet.getByLabel("Month"), "March");
    await keys.to(sheet.getByRole("checkbox", { name: "I am 13 or over" }));
    await keys.press(" ");
    await shoot("focus-checkbox", { fullPage: false });
    await keys.to(sheet.getByTestId("join-terms"));
    await keys.press(" ");
    await keys.enter(sheet.getByTestId("join-submit"));
    await expect(page).toHaveURL(`/shops/${shop.shopId}?welcome=1`, { timeout: SERVER_MS });
    await keys.keptFocus("the shop page after joining");
    await expect(page.getByTestId("member-card")).toContainText("Asha Patel");
  });

  test("[J2] ask for gold; the team finds the request, approves it and is back in the list", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const member = await other(browser, baseURL, page, { role: "customer" });
    try {
      const { shopId } = await seedShop(page, {
        memberUserId: member.userId,
        member: { purchaseCount: 5, progressGold: 720, lastVisitDaysAgo: 3 },
      });
      const phone = member.keys.page;
      await open(phone, `/shops/${shopId}`);
      await member.keys.enter(phone.getByTestId("request-points"));
      await expect(phone.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });
      await member.keys.keptFocus("the request is sent");

      const keys = await Keys.arm(page);
      await signInAs("staff", { shopId });
      await open(page, "/dashboard/requests");
      const approve = page.getByRole("button", { name: `Approve ${NAME}` });
      await keys.enter(approve);
      const panel = page.getByRole("dialog", { name: "Process request" });
      await expect(panel).toBeVisible({ timeout: SERVER_MS });
      await shoot("focus-approve-open", { fullPage: false });

      // Escape keeps the request and gives its button focus back.
      await keys.press("Escape");
      await expect(panel).toBeHidden();
      await expect(approve).toBeFocused();
      await shoot("focus-approve-button", { fullPage: false });

      await keys.press("Enter");
      await keys.type(panel.getByLabel("Amount spent (£)"), "4.50");
      await keys.type(panel.getByLabel("Items (optional)"), "Flat white");
      await keys.enter(panel.getByTestId("approve-submit"));
      const done = panel.getByTestId("approve-done");
      await expect(done).toBeFocused({ timeout: SERVER_MS });
      await keys.press("Enter");
      await expect(panel).toBeHidden();
      await expect(page.getByTestId("requests-empty")).toBeVisible({ timeout: SERVER_MS });
      await keys.keptFocus("the approved request left the list");
    } finally {
      await member.context.close();
    }
  });

  test("[J3] redeem a reward from the Vault; the team confirms the code", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const member = await other(browser, baseURL, page, { role: "customer" });
    try {
      const { shopId } = await seedShop(page, {
        memberUserId: member.userId,
        member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2 },
        visits: 1,
        celebrate: false,
      });
      const phone = member.keys.page;
      await open(phone, `/vault/${shopId}`);
      await member.keys.enter(
        phone.getByTestId("vault-rewards").getByTestId("reward-redeem").first(),
      );
      const sheet = phone.getByTestId("redeem-sheet");
      await expect(sheet).toBeVisible({ timeout: SERVER_MS });
      await member.keys.enter(sheet.getByTestId("redeem-button"));
      const code = await codeOn(phone, "redeem-code", "Redeem code");
      await member.keys.keptFocus("the code replaced the button");

      const keys = await Keys.arm(page);
      await signInAs("staff", { shopId });
      await open(page, "/dashboard/requests");
      const field = page.getByTestId("redeem-confirm-code");
      await keys.type(field, "222222");
      await keys.enter(page.getByTestId("redeem-confirm-submit"));
      await expect(page.getByTestId("redeem-confirm")).toContainText("Code not recognised", {
        timeout: SERVER_MS,
      });
      await expect(field, "a refused code is ready to be typed again").toBeFocused();
      await shoot("focus-refused-code", { fullPage: false });
      await keys.press("ControlOrMeta+a");
      await page.keyboard.type(code);
      await keys.press("Enter");
      await expect(page.getByTestId("redeem-confirmed")).toContainText("Redeemed:", {
        timeout: SERVER_MS,
      });
      await keys.keptFocus("the code is confirmed");

      await relay(page.request, shopId);
      await expect(phone.getByTestId("redeem-done")).toBeVisible({ timeout: SERVER_MS });
      await member.keys.press("Escape");
      await expect(sheet).toBeHidden();
      await member.keys.keptFocus("the redeemed reward left the list");
    } finally {
      await member.context.close();
    }
  });

  for (const stars of [1, 5]) {
    test(`[J5] ${String(stars)} star: the pop-up, Send, then Post on Google, all by keyboard`, async ({
      page,
      signInAs,
      shoot,
    }) => {
      const keys = await Keys.arm(page);
      await page
        .context()
        .route("https://search.google.com/**", (route) =>
          route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }),
        );
      // Headless Chromium refuses the clipboard; the words being copied is review-sheet.spec's.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: () => Promise.resolve() },
        });
      });
      const { userId } = await signInAs("customer", { profile: true });
      const shop = await seedShop(page, { memberUserId: userId, visits: 1 });
      await open(page, `/s/${shop.shopCode}`);
      const opener = page.getByTestId("landing-rate");
      await keys.enter(opener);
      const sheet = page.getByRole("dialog", { name: `How was ${shop.name}?` });
      await expect(sheet).toBeVisible({ timeout: SERVER_MS });
      await keys.choose(
        sheet.getByRole("radiogroup").first(),
        sheet.getByRole("radio", { name: stars === 1 ? "1 star" : "5 stars" }),
      );
      await shoot(`focus-${String(stars)}-star`, { fullPage: false });
      await keys.enter(sheet.getByTestId("review-submit"));
      const ask = page.getByRole("dialog", { name: `What could ${shop.name} do better?` });
      await expect(ask).toBeVisible();
      await keys.keptFocus("the pop-up opened");
      const chip = ask.getByRole("button", { name: "Quick service" });
      await keys.to(chip);
      await keys.press(" ");
      await expect(chip).toHaveAttribute("aria-pressed", "true");
      await keys.type(ask.getByLabel("Add a note (optional)"), "In and out in five minutes.");
      await keys.enter(ask.getByRole("button", { name: "Send to the shop" }));
      const sent = page.getByRole("dialog", { name: "We heard you" });
      await expect(sent.getByTestId("review-message")).toBeFocused({ timeout: SERVER_MS });
      await keys.keptFocus("the feedback was sent");
      const popup = page.waitForEvent("popup");
      await keys.enter(sent.getByRole("button", { name: "Post on Google" }));
      await (await popup).close();
      await keys.press("Escape");
      await expect(sent).toBeHidden();
      // A rating is asked for once, so the button that opened the sheet may be gone: focus stays where it was.
      await keys.keptFocus("the sheet closed");
    });
  }

  test("[P5-14] on a slow connection the watchers arrive after the first press: focus is still kept", async ({
    page,
  }) => {
    // The one chunk that carries `keepFocus` waits until the button it should answer for is gone (KI-289).
    let release = (): void => undefined;
    const pressed = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (body.includes("data-focus-landing")) {
        held += 1;
        await pressed;
      }
      await route.fulfill({ response, body });
    });
    // The sign-in form: it goes when the email is on its way, and nothing on the page places focus itself (the review
    // sheet, used here before P5-14 W8, now does).
    await page.goto("/sign-in");
    const field = page.getByLabel("Email");
    await expect(field).toBeEnabled({ timeout: SERVER_MS });
    await field.focus();
    await page.keyboard.type(uniqueEmail("e2e-late-watch"));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Check your email")).toBeVisible({ timeout: SERVER_MS });
    await expect(field).toHaveCount(0);
    expect(held, "the watchers' chunk was asked for and held").toBe(1);
    await expect(page.locator("body")).toBeFocused();
    release();
    await expect(page.locator("body")).not.toBeFocused({ timeout: SERVER_MS });
    // A chunk still on its way when the page closes would fail the test in its handler (KI-299).
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("[J6] the owner posts a Daily Drop; an unfinished form points at what is missing", async ({
    page,
    signInAs,
    shoot,
  }) => {
    const keys = await Keys.arm(page);
    const { shopId } = await signInAs("owner");
    await open(page, "/dashboard/offers");
    await keys.enter(page.getByTestId("offers-new").first());
    await expect(page).toHaveURL(/\/dashboard\/offers\/new$/, { timeout: SERVER_MS });
    await ready(page);
    await keys.keptFocus("the new page");
    await keys.choose(
      page.getByTestId("offer-type").getByRole("radiogroup"),
      page.getByRole("radio", { name: /Daily Drop/ }),
    );
    await shoot("focus-offer-type", { fullPage: false });
    await keys.enter(page.getByTestId("offer-publish"));
    const title = page.getByTestId("offer-title");
    await expect(title).toBeFocused();
    await page.keyboard.type("Free cookie today");
    await keys.type(page.getByTestId("offer-description"), "A free cookie with any hot drink.");
    await keys.type(page.getByTestId("banner-headline"), "Free cookie");
    await keys.enter(page.getByTestId("offer-publish"));
    await expect
      .poll(
        async () =>
          (await post<{ results: unknown[] }>(page, "offer-banner-jobs", { shopId })).results
            .length,
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: 30_000 });
    await keys.keptFocus("back in the list");
    await expect(page.getByTestId("offer-row")).toContainText("Free cookie today");
  });

  test("[J6] a member claims an offer; the team confirms it with their member ID", async ({
    page,
    browser,
    baseURL,
    signInAs,
  }) => {
    const member = await other(browser, baseURL, page, { role: "customer", profile: true });
    try {
      const { shopId } = await seedShop(page, { memberUserId: member.userId });
      const { ids } = await post<{ ids: string[] }>(page, "offers", {
        shopId,
        offers: [{ title: "Free cookie" }],
      });
      const phone = member.keys.page;
      await open(phone, `/offers/${ids[0] ?? ""}`);
      await member.keys.enter(phone.getByTestId("claim-button"));
      const code = await codeOn(phone, "claim-card", "Offer code");
      await member.keys.keptFocus("the code replaced the button");
      const memberId = (await phone.getByTestId("claim-member-id").textContent()) ?? "";

      const keys = await Keys.arm(page);
      await signInAs("staff", { shopId });
      await open(page, "/dashboard/requests");
      const box = page.getByTestId("redeem-confirm");
      await keys.choose(box.getByRole("radiogroup"), box.getByRole("radio", { name: "Offer" }));
      await keys.type(page.getByTestId("redeem-confirm-member"), memberId);
      await keys.type(page.getByTestId("redeem-confirm-code"), code);
      await keys.press("Enter");
      await expect(page.getByTestId("redeem-confirmed")).toContainText("Offer used:", {
        timeout: SERVER_MS,
      });
    } finally {
      await member.context.close();
    }
  });

  test("[J12] ask for a copy of my data, then delete the account; an unticked box gets the focus", async ({
    page,
    signInAs,
    shoot,
  }) => {
    const keys = await Keys.arm(page);
    const { userId } = await signInAs("customer");
    await seedShop(page, { memberUserId: userId });
    await open(page, "/me/privacy");
    await keys.enter(page.getByTestId("privacy-export-ask"));
    await expect(page.getByTestId("privacy-export-pending")).toBeVisible({ timeout: SERVER_MS });
    await keys.keptFocus("the copy is being prepared");
    await keys.enter(page.getByTestId("privacy-delete-link"));
    await expect(page).toHaveURL(/\/me\/privacy\/delete$/, { timeout: SERVER_MS });
    await ready(page);
    await keys.keptFocus("the confirm page");
    await keys.enter(page.getByTestId("delete-confirm"));
    const box = page.getByRole("checkbox", { name: /I understand that my account/ });
    await expect(box).toBeFocused();
    await shoot("focus-unticked-box", { fullPage: false });
    await keys.press(" ");
    await keys.enter(page.getByTestId("delete-confirm"));
    await expect(page).toHaveURL(/\/delete-account\/done$/, { timeout: SERVER_MS });
  });

  test("the skip link goes past the menus to the page", async ({ page, signInAs, shoot }) => {
    const keys = await Keys.arm(page);
    await signInAs("owner");
    await open(page, "/dashboard");
    await keys.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await shoot("focus-skip-link", { fullPage: false });
    await keys.press("Enter");
    await keys.press("Tab");
    expect(
      await page.evaluate(() => document.querySelector("#main")?.contains(document.activeElement)),
    ).toBe(true);
  });

  test("a page opened from a link: its heading has the focus and its name is said once", async ({
    page,
    signInAs,
  }) => {
    const keys = await Keys.arm(page);
    await signInAs("customer");
    await open(page, "/me");
    await keys.enter(page.getByRole("main").getByRole("link", { name: /Privacy and data/ }));
    await expect(page.getByRole("heading", { level: 1, name: "Privacy and data" })).toBeFocused({
      timeout: SERVER_MS,
    });
    // Next.js announces the new title too: silent while the heading says it.
    const announcer = () =>
      page.evaluate(
        () =>
          document
            .querySelector("next-route-announcer")
            ?.shadowRoot?.querySelector("[aria-live]")
            ?.getAttribute("aria-live") ?? null,
      );
    expect(await announcer()).toBe("off");
  });

  test("Back closes the approve panel first; the next Back leaves the page", async ({
    page,
    browser,
    baseURL,
    signInAs,
  }) => {
    const member = await other(browser, baseURL, page, { role: "customer" });
    try {
      const { shopId } = await seedShop(page, { memberUserId: member.userId, openRequests: 1 });
      const keys = await Keys.arm(page);
      await signInAs("staff", { shopId });
      for (const url of ["/dashboard/requests", "/dashboard"]) {
        await open(page, "/dashboard/customers");
        await open(page, url);
        for (const what of ["Approve", "Reject"]) {
          const opener = page.getByRole("button", { name: new RegExp(`^${what} `) }).first();
          await keys.enter(opener);
          await expect(page.getByRole("dialog")).toBeVisible({ timeout: SERVER_MS });
          await page.goBack();
          await expect(page.getByRole("dialog")).toHaveCount(0);
          await expect(page).toHaveURL(new RegExp(`${url}$`));
          await expect(opener).toBeFocused();
        }
        await page.goBack();
        await expect(page).toHaveURL(/\/dashboard\/customers$/);
      }
    } finally {
      await member.context.close();
    }
  });

  test("Back closes the More sheet first; a page opened from it is one Back away", async ({
    page,
    signInAs,
  }) => {
    test.skip((page.viewportSize()?.width ?? 0) >= 1024, "the dock is the phone and tablet menu");
    const keys = await Keys.arm(page);
    await signInAs("owner");
    await open(page, "/dashboard/customers");
    await open(page, "/dashboard");
    const more = page.getByRole("button", { name: /^More/ });
    const sheet = page.getByRole("dialog", { name: "More" });
    await keys.enter(more);
    await expect(sheet).toBeVisible();
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(more).toBeFocused();

    await keys.press("Enter");
    await keys.enter(sheet.getByRole("link", { name: "Offers" }));
    await expect(page).toHaveURL(/\/dashboard\/offers$/, { timeout: SERVER_MS });
    await expect(sheet).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(sheet).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard\/customers$/);
  });

  test("a complaint: the first missing answer has the focus, then the thank-you", async ({
    page,
    signInAs,
  }) => {
    const keys = await Keys.arm(page);
    await signInAs("customer");
    await open(page, "/me/privacy/complaint");
    const send = page.getByRole("main").locator('button[type="submit"]');
    await keys.enter(send);
    const about = page.getByTestId("complaint-about");
    await expect(about).toBeFocused();
    await about.selectOption({ index: 1 });
    await keys.enter(send);
    await expect(page.getByTestId("complaint-details")).toBeFocused();
    await page.keyboard.type("I asked for my data a month ago and heard nothing back.");
    await keys.enter(send);
    await expect(page.getByTestId("complaint-back")).toBeVisible({ timeout: SERVER_MS });
    await keys.keptFocus("the form became the answer");
  });
});
