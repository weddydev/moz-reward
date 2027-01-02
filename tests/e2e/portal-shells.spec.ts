import { join } from "node:path";
import { expectTabFocusClearOfDock } from "./support/occlusion";
import { expect, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P0-12 step E: the portal shells of DESIGN §5 (production build). Desktop projects check the rail and the
 * sidebar; phone projects the bottom navs, the raised Scan button, "More" and the clearance of fixed UI.
 */
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 768;

/**
 * The element's box once the animations that move it have finished (no fixed sleeps). Its own animations only:
 * a Molten toast's children run the 3.6 s progress bar and the coin spin (PD-04), which never move the toast,
 * and the bar runs until the toast leaves, so waiting on the subtree outlived the toast (CI 45006025356).
 */
async function settledBox(locator: Locator) {
  await expect
    .poll(() =>
      locator.evaluate((el) => el.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0);
  // Then the box itself, polled until two reads agree: a frame-starved Linux WebKit reports the animation
  // finished while the box still holds the last frame drawn (KI-10), so one read can be mid-way.
  let last = "";
  await expect
    .poll(async () => {
      const now = JSON.stringify(await locator.boundingBox());
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return locator.boundingBox();
}

test.describe("[P0-12] portal shells", () => {
  test("customer: rail on desktop, bottom nav with a raised Scan on phones", async ({
    shoot,
    page,
    signInAs,
  }) => {
    await signInAs("customer");
    await page.goto("/wallet");
    await expect(page.getByRole("heading", { level: 1, name: "Wallet" })).toBeVisible();
    if (isPhone(page)) {
      const bar = page.locator('[data-portal-nav="bottom"]');
      await expect(bar).toBeVisible();
      await expect(bar.getByRole("link")).toHaveText([/Wallet/, /Offers/, /Scan/, /Market/, /Me/]);
      // The floating dock's raised Scan coin (PD-07; reference `.scan`).
      await expect(bar.locator("[data-raised]")).toHaveCSS("width", "62px");
      await expect(bar.getByRole("link", { name: "Wallet" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      // Header: notifications for a signed-in customer; a customer-only account has nothing to switch to.
      await expect(page.getByRole("link", { name: "Notifications" })).toBeVisible();
      await expect(page.locator("[data-portal-switcher]")).toHaveCount(0);
    } else {
      const rail = page.locator('[data-portal-nav="side"]');
      await expect(rail).toBeVisible();
      await expect(rail.getByRole("link")).toHaveText([
        /Moz Rewards/,
        /Wallet/,
        /Offers/,
        /Market/,
        /Notifications/,
        /Me/,
      ]);
      // Collapsed: the rail takes 72px of the layout and the page starts beside it.
      const main = await page.locator("main").boundingBox();
      expect(main?.x).toBe(72);
    }
    await shoot("customer-wallet");
  });

  test("customer rail: opens for its own popover and with the labels toggle; Esc closes", async ({
    page,
    signInAs,
  }) => {
    test.skip(isPhone(page), "the rail is a tablet/desktop pattern");
    await signInAs("staff"); // staff have two portals, so the rail shows the role switcher
    await page.goto("/wallet");
    const rail = page.locator('[data-portal-nav="side"]');
    const isOpen = () => rail.evaluate((el) => getComputedStyle(el).clipPath.includes("-40px"));
    // Precondition made explicit (CI 43731891806 found it open once on desktop1440, cause not reproduced in 20
    // local runs): the pointer is over the content, not the rail, and nothing in the rail has focus.
    await page.mouse.move(720, 450);
    await expect.poll(isOpen).toBe(false);
    // The role switcher's popover lives in <body>; the rail must stay open behind it.
    await rail.getByRole("button", { name: "Switch portal" }).click();
    await expect(page.getByRole("dialog", { name: "Switch portal" })).toBeVisible();
    await page.mouse.move(900, 400);
    await expect.poll(isOpen).toBe(true);
    await page.keyboard.press("Escape");
    // Touch and tablet: the toggle opens the labels until Esc.
    await page.mouse.move(900, 400);
    await rail.getByRole("button", { name: "Show labels" }).click();
    await expect(rail.getByRole("button", { name: "Hide labels" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await page.mouse.move(900, 400);
    await expect.poll(isOpen).toBe(true);
    await page.keyboard.press("Escape");
    await expect(rail.getByRole("button", { name: "Show labels" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  test("a visitor on a public page gets Sign in instead of account actions", async ({ page }) => {
    await page.goto("/offers");
    await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Sign in", exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: "Notifications" }).filter({ visible: true }),
    ).toHaveCount(isPhone(page) ? 0 : 1);
  });

  test("shop staff: sidebar with shop card and plan state, or bottom nav with More", async ({
    shoot,
    page,
    signInAs,
  }) => {
    await signInAs("staff");
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    if (isPhone(page)) {
      const bar = page.locator('[data-portal-nav="bottom"]');
      await expect(bar.getByRole("link")).toHaveText([/Home/, /Requests/, /Scan/, /Customers/]);
      await bar.getByRole("button", { name: "More" }).click();
      const sheet = page.getByRole("dialog", { name: "More" });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("link", { name: "Suggestions" })).toBeVisible();
      // Owner-only pages are not offered to staff; the role switcher reaches the customer app.
      await expect(sheet.getByRole("link", { name: "Staff" })).toHaveCount(0);
      await expect(sheet.getByRole("link", { name: "Settings" })).toHaveCount(0);
      await expect(sheet.getByRole("link", { name: "Customer app" })).toBeVisible();
      await shoot("shop-more");
      await sheet.getByRole("link", { name: "Feedback" }).click();
      await expect(page).toHaveURL(/\/dashboard\/feedback$/);
      await expect(sheet).toBeHidden();
      // One of More's pages is open: More holds the dock's gold (PD-07).
      await expect(bar.getByRole("button", { name: "More" })).toHaveAttribute("data-current", "");
    } else {
      const side = page.locator('[data-portal-nav="side"]');
      await expect(side.locator("[data-shop-switcher]")).toBeVisible();
      await expect(side.locator("[data-plan-status]")).toBeVisible();
      // Staff see the plan state but get no link to Settings (owner only).
      await expect(side.locator("a[data-plan-status]")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Scan member QR" })).toBeVisible();
      await side.getByRole("button", { name: "Switch portal" }).click();
      await expect(page.getByRole("link", { name: "Customer app" })).toBeVisible();
      await shoot("shop-desktop");
    }
  });

  for (const [role, path] of [
    ["staff", "/dashboard"],
    ["admin_owner", "/admin"],
  ] as const) {
    test(`[P5-14] ${role}: Sign out in the menu ends the session`, async ({ page, signInAs }) => {
      await signInAs(role);
      await page.goto(path);
      const phone = isPhone(page);
      if (phone) {
        await page
          .locator('[data-portal-nav="bottom"]')
          .getByRole("button", { name: "More" })
          .click();
      }
      const menu = phone
        ? page.getByRole("dialog", { name: "More" })
        : page.locator('[data-portal-nav="side"]');
      const signOut = menu.getByRole("button", { name: "Sign out" });
      await signOut.scrollIntoViewIfNeeded();
      await signOut.click();
      await expect(page).toHaveURL(/\/staff\/sign-in/);
      await page.goto(path);
      await expect(page).toHaveURL(/\/staff\/sign-in/);
    });
  }

  test("[P5-14] a long menu fades at the edge that has more; the open rail names its switcher", async ({
    page,
    signInAs,
  }) => {
    test.skip(isPhone(page), "desktop menus");
    await signInAs("staff");
    await page.setViewportSize({ width: 1280, height: 560 });
    await page.goto("/dashboard");
    const list = page.locator('[data-portal-nav="side"] ul.scroll-cue');
    await expect(list).toHaveAttribute("data-overflow");
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(list).not.toHaveAttribute("data-overflow");
    await expect(list).toHaveAttribute("data-scrolled");
    await page.setViewportSize({ width: 1280, height: 1400 });
    await expect(list).not.toHaveAttribute("data-overflow");

    await page.goto("/wallet");
    const rail = page.locator('[data-portal-nav="side"]');
    const label = rail.locator("[data-portal-switcher] .rail-label");
    await expect(label).toHaveCSS("opacity", "0");
    await rail.getByRole("button", { name: "Show labels" }).click();
    await expect(label).toHaveCSS("opacity", "1");
    await expect(label).toHaveText("Switch portal");
  });

  test("shop owner: plan footer links to Settings on desktop", async ({ page, signInAs }) => {
    test.skip(isPhone(page), "desktop sidebar");
    await signInAs("owner");
    await page.goto("/dashboard");
    await expect(page.locator('[data-portal-nav="side"] a[data-plan-status]')).toHaveAttribute(
      "href",
      "/dashboard/settings",
    );
  });

  test("admin: sidebar with every page the role may open; phones get the admin bottom nav", async ({
    shoot,
    page,
    signInAs,
  }) => {
    await signInAs("admin_moderator");
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    if (isPhone(page)) {
      const bar = page.locator('[data-portal-nav="bottom"]');
      // A moderator may not open Applications or Shops: the bar shows only what the role may open.
      await expect(bar.getByRole("link")).toHaveText([/Overview/, /Moderate/]);
      await expect(bar.getByRole("button", { name: "More" })).toBeVisible();
    } else {
      const side = page.locator('[data-portal-nav="side"]');
      await expect(side.getByRole("link")).toHaveText([
        /Overview/,
        /Moderation/,
        /Fraud monitor/,
        /Content settings/,
      ]);
      await expect(side).toContainText("Admin · Moderator");
    }
    await shoot("admin-overview");
  });
});

test.describe("[P0-12] portal shells at 320px", () => {
  test.use({ viewport: { width: 320, height: 640 } });

  for (const [role, path] of [
    ["customer", "/wallet"],
    ["owner", "/dashboard"],
    ["admin_owner", "/admin"],
  ] as const) {
    test(`${role}: no sideways scroll, every bottom-nav label readable`, async ({
      shoot,
      page,
      signInAs,
    }) => {
      await signInAs(role);
      await page.goto(path);
      await expect(page.locator('[data-portal-nav="bottom"]')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      for (const label of await page.locator('[data-portal-nav="bottom"] [data-nav-label]').all()) {
        // A truncated label would be cut with an ellipsis: its content fits its box.
        expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await shoot(`${role}-320`);
    });
  }

  test("[P3-14] a visitor's Sign in stays on one line in the header", async ({ shoot, page }) => {
    // P3-B close review: at 320 the header's "Sign in" wrapped onto two lines.
    await page.goto("/offers");
    await expect(page.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
    const signIn = page.locator("header").getByRole("link", { name: "Sign in", exact: true });
    await expect(signIn).toBeVisible();
    // The small button's height: one line of text, not two.
    expect(await signIn.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(46);
    // The row keeps the page's 16 px margin on the right too (design review M1: it was 8 px).
    expect(
      await signIn.evaluate(
        (el) => document.documentElement.clientWidth - el.getBoundingClientRect().right,
      ),
    ).toBeGreaterThanOrEqual(16);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
    await shoot("visitor-320");
  });
});

const CONTROLS =
  "main a[href], main button:not([disabled]), main input:not([type=hidden]), main select, main textarea";

/**
 * A control in the page's main content that sits in the viewport but behind the dock at the top of the page: Tab
 * reaches it without the browser scrolling, so without the shell's `scroll-padding-bottom` it stays under the dock
 * (one that starts below the fold is scrolled to the middle and proves nothing). The viewport's height at `width`
 * is stepped until one does, so the check doesn't hang on how tall the page's content happens to be.
 */
async function controlBehindDock(page: Page, width: number): Promise<Locator> {
  for (let height = 560; height <= 900; height += 12) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    const index = await page.evaluate((selector) => {
      const dock = document.querySelector('[data-portal-nav="bottom"]')?.getBoundingClientRect();
      if (!dock || dock.height === 0) return -1;
      return [...document.querySelectorAll<HTMLElement>(selector)].findIndex((c) => {
        const r = c.getBoundingClientRect();
        return (
          c.checkVisibility() && r.top >= 0 && r.bottom <= window.innerHeight && r.bottom > dock.top
        );
      });
    }, CONTROLS);
    if (index >= 0) return page.locator(CONTROLS).nth(index);
  }
  throw new Error("no control sits behind the dock at any height from 560 to 900 px");
}

test.describe("[P0-12] portal shells: keyboard focus clears the dock (WCAG 2.2 2.4.11)", () => {
  // P4-C close QA1: the shop shell (dock below lg) and the customer shell (dock below md) scroll a focused control
  // clear of the dock, as the admin shell does (admin-fraud.spec).
  for (const width of [320, 390]) {
    for (const [role, path] of [
      ["customer", "/wallet"],
      ["owner", "/dashboard"],
    ] as const) {
      test(`${role} at ${String(width)}: Tab to a control below the dock lands it clear of the dock`, async ({
        page,
        signInAs,
      }) => {
        test.skip(
          test.info().project.name !== "chromium",
          "keyboard focus scrolling; one desktop browser",
        );
        await page.setViewportSize({ width, height: 640 });
        await signInAs(role);
        await page.goto(path);
        await expect(page.locator('[data-portal-nav="bottom"]')).toBeVisible();
        await expectTabFocusClearOfDock(await controlBehindDock(page, width));
      });
    }
  }
});

test.describe("[P0-12] portal shells, consent undecided", () => {
  // The cookie notice shows until a choice is stored.
  test.use({ analyticsConsent: null });

  test("phones: nothing hides under the bottom nav; the cookie notice and toasts clear it", async ({
    shoot,
    page,
    signInAs,
  }) => {
    test.skip(!isPhone(page), "phone layout");
    await signInAs("customer");
    await page.goto("/wallet");
    const bar = page.locator('[data-portal-nav="bottom"]');
    const notice = page.getByRole("region", { name: "Cookies" });
    await expect(notice).toBeVisible();
    const barBox = await bar.boundingBox();
    const raised = await bar.locator("[data-raised]").boundingBox();
    const noticeBox = await notice.boundingBox();
    if (!barBox || !raised || !noticeBox) throw new Error("no boxes");
    // The raised button rises above the bar; the notice sits above both.
    expect(raised.y).toBeLessThan(barBox.y);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(raised.y);
    await shoot("customer-cookie-notice");
    await notice.getByRole("button", { name: "No thanks" }).click();
    // Scrolled to the end, the last of the page content ends above the raised button.
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    const content = await page.locator("[data-route-content]").boundingBox();
    if (!content) throw new Error("no content box");
    expect(content.y + content.height).toBeLessThanOrEqual(raised.y + 1);
  });
});

test.describe("[P0-12] shop switcher, toasts across navigation, per-item deny", () => {
  test("staff of two shops switch shop: the dashboard reloads on the chosen shop", async ({
    page,
    signInAs,
  }) => {
    await signInAs("staff", { extraShops: 1 });
    await page.goto("/dashboard");
    const current = async (): Promise<string> =>
      isPhone(page)
        ? ((await page.locator("[data-active-shop]").textContent()) ?? "")
        : ((await page.locator("[data-shop-switcher] button").first().textContent()) ?? "");
    const before = await current();
    if (isPhone(page)) {
      await page
        .locator('[data-portal-nav="bottom"]')
        .getByRole("button", { name: "More" })
        .click();
      const list = page
        .getByRole("dialog", { name: "More" })
        .getByRole("list", { name: "Your shops" });
      await list.locator("button:not([aria-current])").click();
    } else {
      await page
        .locator("[data-shop-switcher]")
        .getByRole("button", { name: /Switch shop/ })
        .click();
      await page
        .getByRole("list", { name: "Your shops" })
        .locator("button:not([aria-current])")
        .click();
    }
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect.poll(current).not.toBe(before);
  });

  test("a toast shown before a navigation stays at the bottom of the screen after it", async ({
    page,
    signInAs,
  }) => {
    test.skip(isPhone(page), "desktop: the shop card popover; phones use the same Toaster");
    await signInAs("staff", { extraShops: 1 });
    await page.goto("/dashboard");
    const openSwitcher = () =>
      page
        .locator("[data-shop-switcher]")
        .getByRole("button", { name: /Switch shop/ })
        .click();
    const other = () =>
      page.getByRole("list", { name: "Your shops" }).locator("button:not([aria-current])");
    // One real switch, to learn the action request…
    const sent = page.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
    await openSwitcher();
    await other().click();
    const req = await sent;
    await expect(page.locator("[data-shop-switcher]")).toContainText("Second Shop 1");
    // A successful switch closes the switcher.
    await expect(page.getByRole("dialog", { name: "Switch shop" })).toHaveCount(0);
    // …then use up the action's rate limit (30 a minute per user) the way a script would.
    const api = page.context().request;
    for (let i = 0; i < 30; i++) {
      await api.post(req.url(), {
        headers: {
          "next-action": req.headers()["next-action"] ?? "",
          "content-type": "text/plain;charset=UTF-8",
          accept: "text/x-component",
        },
        data: req.postData() ?? "",
      });
    }
    // A later visit: the next switch from the page is refused, and the switcher says so in a toast.
    await page.reload();
    await openSwitcher();
    await other().click();
    const toastEl = page.locator("[data-tone]", { hasText: /too many/i });
    await expect(toastEl).toBeVisible();
    const before = await settledBox(toastEl);
    // The switcher stays open after an error (to try again); focus stays in it, so Esc closes it.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Switch shop" })).toHaveCount(0);
    await page
      .locator('[data-portal-nav="side"]')
      .getByRole("link", { name: "Requests" })
      .click({ timeout: 5000 });
    await expect(page).toHaveURL(/\/dashboard\/requests$/);
    await expect(page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();
    await expect(toastEl).toBeVisible();
    const after = await settledBox(toastEl);
    const vh = page.viewportSize()?.height ?? 0;
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? -100))).toBeLessThanOrEqual(1);
    expect((after?.y ?? 0) + (after?.height ?? 0)).toBeGreaterThan(vh - 120);
  });

  test("per-item deny on a client navigation: no page content in the answer", async ({
    page,
    signInAs,
  }) => {
    await signInAs("staff");
    await page.goto("/dashboard");
    // Capture the headers of a real client navigation (RSC request with the router state)…
    const nav = page.waitForRequest(
      (r) =>
        r.url().includes("/dashboard/requests") &&
        r.headers()["rsc"] === "1" &&
        !r.headers()["next-router-prefetch"],
    );
    const link = isPhone(page)
      ? page.locator('[data-portal-nav="bottom"]').getByRole("link", { name: "Requests" })
      : page.locator('[data-portal-nav="side"]').getByRole("link", { name: "Requests" });
    await link.click();
    const headers = (await nav).headers();
    // …and replay it for an owner-only page.
    const res = await page.context().request.get("/dashboard/settings?_rsc=e2e", {
      headers: {
        rsc: "1",
        "next-router-state-tree": headers["next-router-state-tree"] ?? "",
        ...(headers["next-url"] ? { "next-url": headers["next-url"] } : {}),
      },
    });
    expect([200, 403]).toContain(res.status());
    const body = await res.text();
    // A full load is a real 403 (the layout gate); a client navigation re-renders only the page segment, under
    // its loading boundary: 200 carrying the 403 signal and none of the page (DECISIONS 13 Nov 2026).
    expect(body).toContain("NEXT_HTTP_ERROR_FALLBACK;403");
    expect(body).not.toContain("Your shop profile, opening hours and plan will show here.");
  });
});

/**
 * Visual snapshots of each shell (mobile 390 and desktop 1440). Tagged @visual: left out of ordinary runs and
 * CI, included when VISUAL=1 (`pnpm gate:phase`, `pnpm e2e:visual`). Per-OS baselines beside this spec.
 * Shop names come from the test factory, so the shop card text is masked (it differs per run). The admin Overview's
 * data board shows fixed numbers from the test API's Overview fixture (P4-08); only its newest-applications list and
 * the worker row, which no fixture fixes, are hidden.
 */
test.describe("[P0-12] portal shell visual snapshots", { tag: "@visual" }, () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "one browser holds the baseline");
  });

  for (const [role, path] of [
    ["customer", "/wallet"],
    ["owner", "/dashboard"],
    ["admin_owner", "/admin"],
  ] as const) {
    for (const width of [390, 1440] as const) {
      test(`${role} shell looks as approved at ${String(width)}px`, async ({ page, signInAs }) => {
        await page.setViewportSize({ width, height: 844 });
        await signInAs(role);
        // P4-08: the admin Overview's board shows fixed numbers (the role's 60 s cache, cleared after the shot).
        const fixture = (on: boolean) =>
          page.request.post("/api/test/overview-fixture", {
            data: { on },
            headers: testApiHeaders(),
          });
        if (role === "admin_owner") {
          // The cache key is shared: another test (a parallel copy, or the 390/1440 twin) may clear it between
          // the call and the load, so it is set again until the fixture's numbers show, as visual-screens does.
          await expect(async () => {
            expect((await fixture(true)).ok()).toBe(true);
            await page.goto(path);
            await expect(page.getByRole("list", { name: "Key numbers" })).toContainText("14,250", {
              timeout: 2_000,
            });
          }).toPass({ timeout: 30_000 });
        } else {
          await page.goto(path);
        }
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        // The mask over the greeting is as wide as its text, which follows the time of day: always the baseline's (KI-519).
        if (role === "customer")
          await page
            .getByTestId("wallet-greeting")
            .locator("p")
            .first()
            .evaluate((p) => {
              p.textContent = "Good morning";
            });
        await expect(page).toHaveScreenshot(`shell-${role}-${String(width)}.png`, {
          animations: "disabled",
          caret: "hide",
          maxDiffPixelRatio: 0.002,
          // The Overview's chart and greeting carry today's weekdays and the shop name (P2-01).
          mask: [
            page.locator("[data-shop-switcher]"),
            page.locator("[data-active-shop]"),
            page.getByTestId("visits-chart"),
            page.locator("main header p"),
          ],
          // The admin Overview's parts no fixture can fix are hidden (the stylesheet says why).
          stylePath: join(__dirname, "support", "visual-admin-board.css"),
        });
        if (role === "admin_owner") await fixture(false);
      });
    }
  }
});

test.describe("[P0-12] P0-D QA fixes", () => {
  test("a second tab follows a shop switch without a reload", async ({ page, signInAs }) => {
    test.skip(isPhone(page), "desktop sidebar shows the shop card");
    await signInAs("staff", { extraShops: 1 });
    await page.goto("/dashboard");
    const other = await page.context().newPage();
    await other.goto("/dashboard");
    const card = (p: Page) => p.locator("[data-shop-switcher]");
    const before = (await card(other).textContent()) ?? "";
    await card(page)
      .getByRole("button", { name: /Switch shop/ })
      .click();
    await page
      .getByRole("list", { name: "Your shops" })
      .locator("button:not([aria-current])")
      .click();
    await expect(card(page)).not.toHaveText(before);
    // The other tab refreshes on its own: its card names the same shop as the first tab's.
    await expect(card(other)).toHaveText((await card(page).textContent()) ?? "");
    await other.close();
  });

  test("phones: Back with More open closes the sheet", async ({ page, signInAs }) => {
    test.skip(!isPhone(page), "the More sheet is the phone pattern");
    await signInAs("staff");
    await page.goto("/dashboard");
    const bar = page.locator('[data-portal-nav="bottom"]');
    await bar.getByRole("link", { name: "Requests" }).click();
    await expect(page).toHaveURL(/\/dashboard\/requests$/);
    await bar.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("dialog", { name: "More" })).toBeVisible();
    // The sheet first, then the page (P5-09).
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "More" })).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard\/requests$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test.describe("offline", () => {
    // The switch request fails on purpose: browsers report the failed fetch (one pattern: Playwright reads a
    // two-item array in `test.use` as [value, options]).
    test.use({
      guardAllow: [
        /^(requestfailed: (POST|GET) |console: Failed to load resource|console: TypeError: (Failed to fetch|Load failed)|pageerror: (Failed to fetch|Load failed))/,
      ],
    });

    test("phones: a failed switch says so inside the More sheet (a toast would sit behind it)", async ({
      page,
      signInAs,
    }) => {
      test.skip(!isPhone(page), "the More sheet is the phone pattern");
      await signInAs("staff", { extraShops: 1 });
      await page.goto("/dashboard");
      await page
        .locator('[data-portal-nav="bottom"]')
        .getByRole("button", { name: "More" })
        .click();
      const sheet = page.getByRole("dialog", { name: "More" });
      await page.context().setOffline(true);
      await sheet
        .getByRole("list", { name: "Your shops" })
        .locator("button:not([aria-current])")
        .click();
      await expect(sheet.getByRole("alert")).toHaveText(/couldn't switch shop/);
      // Inside the sheet, not as a toast hidden behind it.
      await expect(page.locator("[data-tone]")).toHaveCount(0);
      await page.context().setOffline(false);
    });
  });
});
