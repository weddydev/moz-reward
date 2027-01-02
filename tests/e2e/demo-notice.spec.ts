import AxeBuilder from "@axe-core/playwright";
import { DEMO_NOTICE, DEMO_NOTICE_KEY } from "@/lib/demo-notice";
import { AXE_TAGS, expect, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page } from "@playwright/test";

/**
 * DI-04 (production build): the international demo's badge, first-visit notice and `/demo-terms`. Demo mode is turned
 * on for this spec's own requests only (`x-test-flags: demo-mode` behind the test-API walls); the shared E2E server
 * keeps it off, so every other spec and the visual job see today's pages. Screenshots at 320, 390 and 1440
 * (.artifacts/screens/DI-04), with a check that nothing clickable or the nav/dock sits under the badge.
 */

const demoOn = (page: Page): Promise<void> =>
  page.setExtraHTTPHeaders({ ...testApiHeaders(), "x-test-flags": "demo-mode" });

const hydrated = (page: Page): Promise<unknown> =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/** This device has seen this wording (the screens below are about the badge, not the first-visit dialog). */
async function markSeen(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      // storage blocked: nothing to mark
    }
  }, DEMO_NOTICE_KEY);
}

async function seedShop(request: APIRequestContext): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: { status: "active", name: "Demo Badge Café" },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

const notice = (page: Page) => page.getByRole("dialog", { name: DEMO_NOTICE.title });

/**
 * Nothing clickable, no nav and no dock overlaps the badge, at the top of the page and scrolled to its end (the
 * badge floats: content passes under it while scrolling, but never rests there at either end).
 */
async function expectBadgeCoversNothing(page: Page, where: string): Promise<void> {
  for (const end of ["top", "bottom"] as const) {
    await page.evaluate((e) => {
      window.scrollTo(0, e === "top" ? 0 : document.documentElement.scrollHeight);
    }, end);
    const hits = await page.evaluate(() => {
      const badge = document.querySelector<HTMLElement>("[data-demo-badge]");
      if (!badge) return ["no badge"];
      const b = badge.getBoundingClientRect();
      const out: string[] = [];
      const sel =
        "a, button, input, select, textarea, summary, [role=button], [role=link], nav, [data-portal-nav]";
      for (const el of document.querySelectorAll<HTMLElement>(sel)) {
        if (el === badge || badge.contains(el) || el.contains(badge)) continue;
        if (el.closest("dialog:not([open])") || !el.checkVisibility({ visibilityProperty: true }))
          continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const overlap =
          r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
        if (overlap)
          out.push(
            `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 40)}"`,
          );
      }
      return out;
    });
    expect.soft(hits, `${where}, scrolled to the ${end}: under the badge`).toEqual([]);
  }
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
}

async function shootBadge(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  path: string,
): Promise<void> {
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.goto(path);
    await hydrated(page);
    await expect(page.getByTestId("demo-badge")).toBeVisible();
    await expect(notice(page)).toBeHidden();
    await shoot(`${name}-${String(width)}`, { fullPage: false });
    await expectBadgeCoversNothing(page, `${name} at ${String(width)}`);
  }
}

test.describe("[DI-04] demo notice", () => {
  test("demo mode off: no badge, no notice, /demo-terms is a 404", async ({ page }) => {
    await page.goto("/");
    await hydrated(page);
    await expect(page.getByTestId("demo-badge")).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await page.goto("/join");
    await expect(page.getByTestId("join-submit")).toBeVisible();
    await expect(page.getByTestId("demo-badge")).toHaveCount(0);
    const res = await page.request.get("/demo-terms");
    expect(res.status()).toBe(404);
  });

  test("[P5-14] on: the badge is in the first HTML, in its place above the page, before any script", async ({
    request,
  }) => {
    for (const path of ["/", "/join"]) {
      const res = await request.get(path, {
        headers: { ...testApiHeaders(), "x-test-flags": "demo-mode" },
      });
      const html = await res.text();
      const badge = html.indexOf('data-demo-badge=""');
      expect(badge, path).toBeGreaterThan(html.indexOf("<body"));
      // In the page's own flow: not streamed in later (a hidden block a script moves), and above the content.
      expect(html.slice(0, badge), path).not.toMatch(/<div hidden="" id="S:|<main/);
    }
  });

  test("on: the notice shows once, Continue and Esc close it without a network call, focus goes in and back", async ({
    page,
    shoot,
  }) => {
    // Its 1440 shot takes several seconds on a phone project (KI-233).
    test.slow();
    await demoOn(page);
    await page.goto("/");
    await hydrated(page);
    const dialog = notice(page);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(DEMO_NOTICE.paragraphs[1]);
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest("dialog[open]")))
      .toBe(true);
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    const home = page.viewportSize();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await expect(dialog).toBeVisible();
      await shoot(`notice-open-${String(width)}`, { fullPage: false });
    }
    // Back to the project's own size: at 1440 a phone project draws 4320 px wide frames and WebKit stalls (KI-233).
    if (home) await page.setViewportSize(home);

    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));
    await page.getByTestId("demo-notice-continue").click();
    await expect(dialog).toBeHidden();
    expect(requests, "closing makes no network call").toEqual([]);
    expect(await page.evaluate((k) => localStorage.getItem(k), DEMO_NOTICE_KEY)).toBe("1");

    // A reload doesn't bring it back.
    await page.reload();
    await hydrated(page);
    await expect(page.getByTestId("demo-badge")).toBeVisible();
    await expect(dialog).toBeHidden();

    // The badge opens it; Esc closes it and focus returns to the badge.
    const badge = page.getByTestId("demo-badge");
    await badge.click();
    await expect(dialog).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest("dialog[open]")))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(badge).toBeFocused();
  });

  test("on, storage blocked: the notice shows once per page load, never again on a navigation", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      });
    });
    await demoOn(page);
    await page.goto("/");
    await hydrated(page);
    await expect(notice(page)).toBeVisible();
    // The terms link inside it is a client navigation: the notice doesn't come back on the next page.
    await notice(page).getByRole("link", { name: "Read the demo terms" }).click();
    await expect(page).toHaveURL("/demo-terms");
    await expect(page.getByRole("heading", { level: 1, name: "Demo terms" })).toBeVisible();
    await expect(notice(page)).toBeHidden();
    // A new page load shows it once more (nothing could be remembered).
    await page.reload();
    await hydrated(page);
    await expect(notice(page)).toBeVisible();
  });

  test("on: /demo-terms repeats the notice with the contact and the date; links under the badge work", async ({
    page,
  }) => {
    await demoOn(page);
    await markSeen(page);
    const res = await page.goto("/demo-terms");
    expect(res?.status()).toBe(200);
    await hydrated(page);
    for (const p of DEMO_NOTICE.paragraphs)
      await expect(page.getByTestId("demo-terms-notice")).toContainText(p);
    await expect(page.getByTestId("demo-terms-contact")).toBeVisible();
    await expect(page.getByTestId("demo-terms-updated")).toHaveText(
      /^Last updated \d{1,2} \w{3} \d{4}$/,
    );
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    // The badge never blocks the page: the way back still works with it showing.
    await expect(page.getByTestId("demo-badge")).toBeVisible();
    await page.getByRole("link", { name: "Moz Rewards" }).first().click();
    await expect(page).toHaveURL("/");
  });

  test("on: never on the admin console", async ({ page, signInAs }) => {
    await demoOn(page);
    await signInAs("admin_owner");
    await page.goto("/admin");
    await hydrated(page);
    await expect(page.locator("main").first()).toBeVisible();
    await expect(page.getByTestId("demo-badge")).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe("[DI-04] demo badge screens", () => {
  test.skip(
    () => test.info().project.name !== "chromium",
    "screens at 320/390/1440 from one project",
  );

  test("public pages: /, /market, a shop page and /join", async ({ page, shoot }) => {
    test.slow(true, "twelve screens with an overlap check each");
    const { shopCode } = await seedShop(page.request);
    await demoOn(page);
    await markSeen(page);
    await shootBadge(page, shoot, "home", "/");
    await shootBadge(page, shoot, "market", "/market");
    await shootBadge(page, shoot, "shop", `/s/${shopCode}`);
    await shootBadge(page, shoot, "join", "/join");
  });

  test("the member card (Me) and the shop dashboard", async ({ page, shoot, signInAs }) => {
    test.slow(true, "six screens with an overlap check each");
    await demoOn(page);
    await markSeen(page);
    await signInAs("customer");
    await shootBadge(page, shoot, "member-card", "/me");
    await signInAs("owner");
    await shootBadge(page, shoot, "dashboard", "/dashboard");
  });
});

test.describe("[P5-14] the notice's code can't be fetched", () => {
  // The blocked file is the test, not a problem.
  test.use({
    guardAllow: [
      /^(requestfailed: GET \S+\.js\S* (net::ERR_FAILED|Blocked by Web Inspector)|console: Failed to load resource: net::ERR_FAILED)/,
    ],
  });

  test("[P5-14] the page works and the server's badge stays", async ({ page }) => {
    let blocked = 0;
    await page.route(/\/_next\/static\/.+\.js/, async (route) => {
      const res = await route.fetch();
      if (!(await res.text()).includes("demo-notice-continue"))
        return route.fulfill({ response: res });
      blocked++;
      return route.abort();
    });
    await demoOn(page);
    await page.goto("/join");
    await hydrated(page);
    expect(blocked).toBeGreaterThan(0);
    await expect(page.getByTestId("demo-badge")).toBeVisible();
    await expect(page.getByTestId("join-submit")).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    // A file still on its way when the test ends would fail in the handler above (KI-299).
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});
