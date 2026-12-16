import { clientHeaders, consentCookieValue, expect, test } from "./support/test";
import type { Browser, Page } from "@playwright/test";

/**
 * P5-05 criterion "Cookie notice" (COMPLIANCE §2.8, §3): the final copy names strictly necessary cookies, Umami
 * analytics and device signals and links to the Cookie Notice; an answer given to the earlier wording asks again;
 * withdrawing consent through Cookie settings means the next page load sends nothing to the Umami path; Cookie
 * settings (end of the Cookie Notice page, site policy nav) reopens the notice; without JavaScript the notice is
 * readable and says analytics stays off, with no empty strip. Screenshots at 320, 390 and 1440 (.artifacts/screens/P5-05).
 */
test.use({ analyticsConsent: null });

const UMAMI = "/u"; // NEXT_PUBLIC_UMAMI_PATH of the E2E build (consent.spec.ts)
const notice = (page: Page) => page.getByRole("region", { name: "Cookies" });
const analyticsScript = (page: Page) => page.locator("script[data-moz-analytics]");

/** Every request to the Umami path, stubbed so nothing leaves the test. */
async function watchUmami(page: Page): Promise<string[]> {
  const hits: string[] = [];
  await page.route(`**${UMAMI}/**`, async (route) => {
    hits.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 200, contentType: "text/javascript", body: "/* umami stub */" });
  });
  return hits;
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const WIDTHS = [
  { width: 320, height: 720 },
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;

async function noJsContext(browser: Browser, baseURL: string | undefined) {
  return browser.newContext({
    javaScriptEnabled: false,
    extraHTTPHeaders: clientHeaders(),
    ...(baseURL ? { baseURL } : {}),
  });
}

test.describe("[P5-05] cookie notice", () => {
  test("final copy: strictly necessary cookies, Umami, device signals, a link to the Cookie Notice", async ({
    page,
    shoot,
  }) => {
    await page.goto("/");
    const box = notice(page);
    await expect(box).toBeVisible();
    await expect(box).toContainText("strictly necessary cookies");
    await expect(box).toContainText("Umami");
    await expect(box).toContainText("device signals only to prevent fraud");
    await expect(box).toContainText("no ads, no tracking across sites");
    await expect(box.getByRole("button", { name: "Allow analytics" })).toBeVisible();
    if (test.info().project.name === "chromium")
      for (const size of WIDTHS) {
        await page.setViewportSize(size);
        await noHorizontalScroll(page);
        await shoot(`cookie-notice-${String(size.width)}`, { fullPage: false });
      }
    else await shoot("cookie-notice", { fullPage: false });

    const link = box.getByRole("link", { name: "Cookie Notice" });
    await expect(link).toHaveAttribute("href", "/legal/cookie-notice");
    await link.click();
    await expect(page.getByRole("heading", { level: 1, name: "Cookie Notice" })).toBeVisible();
    // Still undecided: the notice stays until the visitor answers.
    await expect(notice(page)).toBeVisible();
  });

  test("an answer given to the earlier wording (v1) asks again and loads no analytics", async ({
    page,
    baseURL,
  }) => {
    const hits = await watchUmami(page);
    await page
      .context()
      .addCookies([
        { name: "moz_consent", value: "analytics-v1-granted", url: baseURL ?? "", sameSite: "Lax" },
      ]);
    await page.goto("/");
    await expect(notice(page)).toBeVisible();
    await expect(notice(page).getByRole("button", { name: "No thanks" })).toBeVisible();
    await expect(analyticsScript(page)).toHaveCount(0);
    expect(hits).toEqual([]);
  });

  test("opt-out: after 'No thanks' in Cookie settings, the next page load sends no request to the Umami path", async ({
    page,
  }) => {
    const hits = await watchUmami(page);
    await page.goto("/legal/cookie-notice");
    await notice(page).getByRole("button", { name: "Allow analytics" }).click();
    await expect(notice(page)).toHaveCount(0);
    await expect.poll(() => hits).toContain(`${UMAMI}/script.js`);
    expect((await page.context().cookies()).find((c) => c.name === "moz_consent")?.value).toBe(
      consentCookieValue("granted"),
    );

    // Change of mind: Cookie settings at the end of the page reopens the notice, focused.
    await page.getByTestId("cookie-settings").click();
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toBeFocused();
    await expect(notice(page)).toContainText("Analytics is on.");
    await notice(page).getByRole("button", { name: "No thanks" }).click();
    await expect(notice(page)).toHaveCount(0);
    expect((await page.context().cookies()).find((c) => c.name === "moz_consent")?.value).toBe(
      consentCookieValue("denied"),
    );

    // The next page load: no script tag, nothing sent to the Umami path.
    hits.length = 0;
    await page.goto("/terms");
    await expect(page.getByRole("heading", { level: 1, name: "Terms of Use" })).toBeVisible();
    await page.waitForLoadState("load");
    await expect(notice(page)).toHaveCount(0);
    await expect(analyticsScript(page)).toHaveCount(0);
    expect(hits).toEqual([]);
  });

  test("opt-out takes effect in the same visit: after 'No thanks' a client-side navigation sends nothing to Umami", async ({
    page,
  }) => {
    // The stub behaves like Umami's tracker: it sends a pageview on load and on every `history.pushState` (a
    // `next/link` navigation), unless `localStorage["umami.disabled"]` is set, which the tracker checks before
    // each send. The real script can't be unloaded, so withdrawal must reach it through that switch.
    const sends: string[] = [];
    await page.route(`**${UMAMI}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `${UMAMI}/api/send`) {
        const body = route.request().postDataJSON() as { url?: unknown } | null;
        sends.push(typeof body?.url === "string" ? body.url : "");
        await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: `(() => {
          const send = () => {
            if (localStorage.getItem("umami.disabled")) return;
            void fetch("${UMAMI}/api/send", { method: "POST", body: JSON.stringify({ url: location.pathname }) });
          };
          const push = history.pushState;
          history.pushState = function (...args) { push.apply(this, args); send(); };
          send();
        })();`,
      });
    });
    const policies = page.getByRole("navigation", { name: "Policies" });

    await page.goto("/legal/cookie-notice");
    await notice(page).getByRole("button", { name: "Allow analytics" }).click();
    await expect.poll(() => sends).toEqual(["/legal/cookie-notice"]);
    // With consent, a client-side navigation is counted (the stub is live, so the check below isn't vacuous).
    await policies.getByRole("link", { name: "Terms of Use" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Terms of Use" })).toBeVisible();
    await expect.poll(() => sends).toEqual(["/legal/cookie-notice", "/terms"]);
    await expect(analyticsScript(page)).toHaveCount(1);

    // Withdraw on the same page, without a reload (the policy nav's Cookie settings), then navigate client-side again.
    await page.getByTestId("cookie-settings-link").click();
    await notice(page).getByRole("button", { name: "No thanks" }).click();
    await expect(notice(page)).toHaveCount(0);
    await policies.getByRole("link", { name: "Privacy Policy" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(sends).toEqual(["/legal/cookie-notice", "/terms"]);

    // Allowing again turns the switch back off: the next client-side navigation is counted.
    await page.getByTestId("cookie-settings-link").click();
    await notice(page).getByRole("button", { name: "Allow analytics" }).click();
    await policies.getByRole("link", { name: "Terms of Use" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Terms of Use" })).toBeVisible();
    await expect.poll(() => sends.at(-1)).toBe("/terms");
  });

  test("at 320 the open notice never hides the end of the page: the last policy link scrolls clear of it", async ({
    page,
  }) => {
    await watchUmami(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto("/legal/cookie-notice");
    await expect(notice(page).getByRole("button", { name: "No thanks" })).toBeVisible();
    const last = page.getByRole("navigation", { name: "Policies" }).getByRole("link").last();
    // The reserve follows the notice's height once React owns it; then scroll to the very end.
    await expect
      .poll(async () => {
        await page.evaluate(() => {
          window.scrollTo(0, document.documentElement.scrollHeight);
        });
        const link = await last.boundingBox();
        const box = await notice(page).boundingBox();
        return link && box ? Math.round(box.y - (link.y + link.height)) : -1;
      })
      .toBeGreaterThanOrEqual(0);
  });

  test("Cookie settings reopens the notice from the Cookie Notice page and the policy nav", async ({
    page,
    baseURL,
    shoot,
  }) => {
    await page.context().addCookies([
      {
        name: "moz_consent",
        value: consentCookieValue("denied"),
        url: baseURL ?? "",
        sameSite: "Lax",
      },
    ]);
    await page.goto("/legal/cookie-notice");
    await expect(notice(page)).toHaveCount(0);
    const button = page.getByTestId("cookie-settings");
    await expect(button).toBeVisible();
    if (test.info().project.name === "chromium")
      for (const size of WIDTHS) {
        await page.setViewportSize(size);
        await button.scrollIntoViewIfNeeded();
        await noHorizontalScroll(page);
        await shoot(`cookie-settings-${String(size.width)}`, { fullPage: false });
      }
    await button.click();
    await expect(notice(page)).toBeVisible();
    await expect(notice(page)).toContainText("Analytics is off.");
    await notice(page).getByRole("button", { name: "No thanks" }).click();
    await expect(notice(page)).toHaveCount(0);

    // The nav's Cookie settings, on another site policy page; a marketplace policy has none.
    await page.goto("/privacy");
    const nav = page.getByRole("navigation", { name: "Policies" });
    await nav.getByRole("button", { name: "Cookie settings" }).click();
    await expect(notice(page)).toBeVisible();
    await notice(page).getByRole("button", { name: "No thanks" }).click();
    await expect(notice(page)).toHaveCount(0);
    await page.goto("/legal/marketplace-rules");
    await expect(page.getByRole("navigation", { name: "Marketplace policies" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cookie settings" })).toHaveCount(0);
  });

  test("without JavaScript: the notice is readable, says analytics stays off, and leaves no empty strip", async ({
    browser,
    baseURL,
  }) => {
    const context = await noJsContext(browser, baseURL);
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto("/");
      const box = notice(page);
      await expect(box).toBeVisible();
      await expect(box).toContainText("strictly necessary cookies");
      await expect(box.getByRole("button")).toHaveCount(0);
      const nojs = box.getByTestId("consent-nojs");
      await expect(nojs).toBeVisible();
      await expect(nojs).toHaveText("Without JavaScript, analytics stays off.");
      // The line takes the buttons' place: their row is gone, and the notice ends right under the line.
      await expect(box.locator("[data-consent-actions]")).toBeHidden();
      expect(await box.locator("[data-consent-actions]").boundingBox()).toBeNull();
      const line = await nojs.boundingBox();
      const outer = await box.boundingBox();
      expect(line && outer).toBeTruthy();
      if (line && outer) {
        const below = outer.y + outer.height - (line.y + line.height);
        expect(below).toBeGreaterThanOrEqual(0);
        expect(below).toBeLessThanOrEqual(24);
      }
      await page.screenshot({
        path: `.artifacts/screens/P5-05/cookie-notice-nojs-320--${test.info().project.name}.png`,
      });
      await expect(box.getByRole("link", { name: "Cookie Notice" })).toHaveAttribute(
        "href",
        "/legal/cookie-notice",
      );

      // The Cookie Notice page's end says the same where the button would be.
      await page.goto("/legal/cookie-notice");
      await expect(page.getByTestId("cookie-settings-nojs")).toBeVisible();
      await expect(page.getByTestId("cookie-settings-nojs")).toHaveText(
        "Without JavaScript, analytics stays off.",
      );
    } finally {
      await context.close();
    }
  });
});
