import AxeBuilder from "@axe-core/playwright";
import { TOTP } from "otpauth";
import { AXE_TAGS, expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Page, Request } from "@playwright/test";

/**
 * P2-12 on the production build (plan docs/phases/P2-12-plan.md §4, §7 E2E): admin support finds a shop on the Shops
 * list by its code, opens it, suspends it with a reason; the shop's owner sees the shop suspended; support restores
 * it. Then view as shop: each dashboard page read-only under its banner (no control in the page on), and Exit back to
 * the shop's admin page. Screenshots of the list, the shop page and the view-as banner at 320 and 1440
 * (.artifacts/screens/P2-12). The owner's email and every server-side refusal: tests/integration/admin-shops.test.ts
 * and view-as.test.ts (E2E runs no worker).
 */

const REASON = "Owner asked us to pause the shop during a refit.";
/** The shop dashboard's pages an owner opens (the view sees what the owner sees). */
const SHOP_PAGES = [
  "/dashboard",
  "/dashboard/requests",
  "/dashboard/customers",
  "/dashboard/loyalty",
  "/dashboard/offers",
  "/dashboard/announcements",
  "/dashboard/analytics",
  "/dashboard/staff",
  "/dashboard/kit",
  "/dashboard/feedback",
  "/dashboard/suggestions",
  "/dashboard/settings",
];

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
  opts?: { fullPage?: boolean },
): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = page.viewportSize();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, opts);
  }
  if (before) await page.setViewportSize(before);
}

/** Opens the shop from the Shops list by searching its code; returns its admin page path. */
async function openShop(page: Page, shopCode: string): Promise<string> {
  await page.goto("/admin/shops");
  await expect(page.getByRole("heading", { level: 1, name: "Shops" })).toBeVisible();
  await page.getByTestId("shops-search").fill(shopCode);
  await page.getByTestId("shops-apply").click();
  await expect(page).toHaveURL(new RegExp(`[?&]q=${shopCode}`));
  await expect(page.getByTestId("shop-row")).toHaveCount(1);
  // The search reloads the page: its list streams in hidden and is revealed late on WebKit (KI-322), and the server's
  // phone cards stay inert until the desktop table replaces them (KI-321), so the click waits for the live link.
  const link = page.getByTestId("shop-link").first();
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();
  await expect(page).toHaveURL(/\/admin\/shops\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname;
}

test.describe("[P2-12] admin shops", () => {
  test("support suspends a shop with a reason → the owner sees it suspended → support restores it", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    const shopId = owner.shopId ?? "";

    await signInAs("admin_support");
    const path = await openShop(page, shopCode);
    await expect(page.getByTestId("shop-status")).toHaveText("Active");
    await expect(page.getByTestId("shop-staff-row")).toHaveCount(1);
    // Support doesn't see the money, and can't close.
    await expect(page.getByTestId("shop-billing")).toHaveCount(0);
    await expect(page.getByTestId("shop-close")).toHaveCount(0);

    await page.getByTestId("shop-suspend").click();
    const confirm = page.getByTestId("suspend-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("suspend-reason").fill("Too short");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("suspend-reason").fill(REASON);
    await confirm.click();
    await expect(page.getByTestId("shop-status")).toHaveText("Suspended");
    await expect(page.getByTestId("shop-suspension-row")).toContainText(REASON);
    await expect(page.getByTestId("shop-suspend")).toHaveCount(0);

    // The list filters by status (the suspended shop is there; the code search narrows it to one row).
    await page.goto(`/admin/shops?status=suspended&q=${shopCode}`);
    await expect(page.getByTestId("shop-row")).toHaveCount(1);
    await page.goto(`/admin/shops?status=closed&q=${shopCode}`);
    await expect(page.getByTestId("shops-empty")).toContainText("No shops match");

    await signInAs("owner", { shopId });
    await page.goto("/dashboard");
    await expect(page.locator('[data-plan-status="suspended"]').first()).toBeAttached();

    await signInAs("admin_support");
    await page.goto(path);
    await page.getByTestId("shop-restore").click();
    await page.getByTestId("restore-reason").fill("Refit finished; the owner is ready again.");
    await page.getByTestId("restore-confirm").click();
    await expect(page.getByTestId("shop-status")).toHaveText("Active");
    await expect(page.getByTestId("shop-suspension-row")).toContainText("Restored: Refit finished");

    await page.goto(`/admin/shops?q=${shopCode}`);
    await shootWidths(page, shoot, "shops-list");
    await page.goto(path);
    await shootWidths(page, shoot, "shop-detail");
  });

  test("view as shop: every dashboard page read-only under the banner, Exit back to the shop page", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("owner");
    const support = await signInAs("admin_support");
    const path = await openShop(page, owner.shopCode ?? "");
    const pageViews = async (): Promise<number> => {
      const res = await page.request.post("/api/test/audit-count", {
        data: { action: "view_as.page", actorId: support.userId },
        headers: testApiHeaders(),
      });
      expect(res.status(), "audit-count").toBe(200);
      return ((await res.json()) as { count: number }).count;
    };
    // A `goto` while the page before is still fetching its chunks cancels them, and WebKit raises that as a
    // ChunkLoadError (KI-52; the view-as start and Exit are full loads): let each page settle before the next.
    const settled = (): Promise<void> => page.waitForLoadState("networkidle");

    await page.getByTestId("view-as-start").click();
    await expect(page).toHaveURL(/\/dashboard$/);
    const banner = page.getByTestId("view-as-banner");
    await expect(banner).toBeVisible();
    // One page view, one audit row: the layout and the page share it (review SR-L2).
    const before = await pageViews();
    await settled();
    await page.goto("/dashboard/customers");
    await expect(banner).toBeVisible();
    expect(await pageViews()).toBe(before + 1);
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner).toContainText("as admin · read-only · ends");
    await expect(banner).toContainText("Changes are turned off while you view this shop.");

    // Every shop page opens read-only: no control in the page is on (the banner's Exit and the header sit outside).
    const enabled = page.locator("main :is(button, input, select, textarea):not(:disabled)");
    for (const path of SHOP_PAGES) {
      await page.goto(path);
      await expect(banner).toBeVisible();
      await expect(page.locator("main fieldset[data-view-as-locked]")).toHaveAttribute(
        "aria-describedby",
        "view-as-reason",
      );
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // A server error under the view would show the error state (and only sometimes log to the console).
      await expect(page.getByText("Something went wrong"), `an error on ${path}`).toHaveCount(0);
      await expect(enabled, `an enabled control on ${path}`).toHaveCount(0);
      await settled();
    }
    await page.goto("/dashboard/settings");
    await expect(page.locator("main button").first()).toBeDisabled();
    // The banner and the top of the page (Settings is very tall).
    await shootWidths(page, shoot, "view-as-banner", { fullPage: false });

    await banner.getByRole("button", { name: "Exit view" }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await settled();
    // The view is over: the dashboard is no longer the admin's to open.
    await page.goto("/dashboard");
    await expect(page.getByTestId("view-as-banner")).toHaveCount(0);
  });
});

const authenticator = (secret: string): TOTP => new TOTP({ secret, digits: 6, period: 30 });

/** axe on the page as it stands (the guard scans only the one a test ends on), once its animations are over. */
async function axeClean(page: Page): Promise<void> {
  // Finite ones only: a loop never finishes.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.effect?.getComputedTiming().iterations === Infinity ||
          (a.playState !== "running" && !a.pending),
      ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .exclude(".m-toast")
    .analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

/** On a phone and a desktop width, then the project's own size again. */
async function atWidths(
  page: Page,
  widths: readonly number[],
  at: (width: number) => Promise<void>,
): Promise<void> {
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await noHorizontalScroll(page);
    await at(width);
  }
  if (before) await page.setViewportSize(before);
}

/**
 * Runs `act` (a press that calls a server action) and waits until the action's POST and the `router.refresh()` after it
 * have finished: a `goto` before then cancels a fetch, which WebKit raises as "Load failed" (KI-52, as in me.spec.ts).
 */
async function settledAfter(page: Page, act: () => Promise<void>): Promise<void> {
  const open = new Set<Request>();
  let refreshes = 0;
  page.on("request", (r) => {
    const headers = r.headers();
    const refresh = r.url().includes("_rsc=") && headers["next-router-prefetch"] === undefined;
    if (refresh) refreshes += 1;
    if (refresh || headers["next-action"] !== undefined) open.add(r);
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  await act();
  await expect.poll(() => refreshes > 0 && open.size === 0, { timeout: 15_000 }).toBe(true);
}

/**
 * P5-14: the owner's Website link takes any https host, so an admin can see a shop's links and take one off its public
 * page. Refusals, the audit row and a second admin at the same moment: tests/integration/admin-shops.test.ts.
 */
test.describe("[P5-14] admin shops: social links", () => {
  test("[P5-14] support reads a shop's links in full and removes one with a reason → gone from its page", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.slow(); // phone projects draw the 1440 shots too (KI-233)
    const owner = await signInAs("owner");
    await page.goto("/dashboard/settings");
    // A fill before React hydrates is wiped by hydration (settings.spec.ts).
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.hydrated === "true" &&
        !document.querySelector("[data-hydrating]"),
    );
    const card = page.getByTestId("settings-social");
    await card.getByLabel("Instagram").fill("@bean.leaf");
    await card
      .getByLabel("Website")
      .fill("https://somewhere-else.example/a-rather-long-page-name-that-has-to-wrap-on-a-phone");
    await settledAfter(page, () => page.getByTestId("settings-social-save").click());
    await expect(page.getByText("Social links saved.").first()).toBeVisible();
    await page.goto(`/s/${owner.shopCode ?? ""}`);
    await expect(page.getByTestId("landing-social").getByRole("link")).toHaveCount(2);

    await signInAs("admin_support");
    await openShop(page, owner.shopCode ?? "");
    const rows = page.getByTestId("shop-social-row");
    await expect(rows).toHaveCount(2);
    const website = rows.filter({ hasText: "Website" }).getByRole("link");
    await expect(website).toHaveAttribute("rel", "noopener noreferrer nofollow");
    await expect(website).toHaveAttribute("target", "_blank");
    await atWidths(page, [320, 1440], async (width) => {
      await shoot(`shop-social-links-${String(width)}`);
    });
    await axeClean(page);

    await page.getByRole("button", { name: "Remove Website link" }).click();
    const confirm = page.getByTestId("social-remove-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("social-remove-reason").fill("The website isn't this shop's own.");
    await atWidths(page, [320, 1440], async (width) => {
      await shoot(`shop-social-remove-${String(width)}`, { fullPage: false });
    });
    await axeClean(page);
    await settledAfter(page, () => confirm.click());
    await expect(page.getByText("Website link removed").first()).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute("data-network", "instagram");

    await page.goto(`/s/${owner.shopCode ?? ""}`);
    const icons = page.getByTestId("landing-social").getByRole("link");
    await expect(icons).toHaveCount(1);
    await expect(icons).toHaveAttribute("data-network", "instagram");
  });
});

/**
 * P5-14 (docs/plans/fu-A-mfareset.md): the admin owner resets a shop member's two-step from the shop page. Every refusal,
 * race and limit: tests/integration/staff-second-factor{,-reset,-walls}.test.ts.
 */
test.describe("[P5-14] admin shops: reset two-step", () => {
  /** Who this test resets. The platform allows 20 a day, which every spec and repeat run shares: out of the count. */
  let member = "";
  const forget = async (page: Page): Promise<void> => {
    const res = await page.request.post("/api/test/staff-reset-forget", {
      data: { email: member },
      headers: testApiHeaders(),
    });
    expect(res.status()).toBe(200);
  };
  test.afterEach(async ({ page }) => {
    if (member) await forget(page);
    member = "";
  });

  test("[P5-14] the dialog asks how the person was checked, for their role; support sees no button", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.slow(); // phone projects draw the 1440 shots too (KI-233)
    const owner = await signInAs("owner");
    await signInAs("admin_support");
    const path = await openShop(page, owner.shopCode ?? "");
    await expect(page.getByTestId("shop-staff-row")).toHaveCount(1);
    await expect(page.getByTestId("two-step-reset")).toHaveCount(0);

    await signInAs("admin_owner", { totp: true });
    await page.goto(path);
    await page.getByTestId("two-step-reset").click();
    const dialog = page.getByRole("dialog", { name: /^Reset two-step for / });
    const go = page.getByTestId("two-step-reset-continue");
    await expect(dialog).toBeVisible();
    await expect(go).toBeDisabled();
    await dialog.getByRole("radio", { name: "No", exact: true }).check();
    await expect(dialog.getByRole("radio", { name: "Rang the owner back" })).toBeVisible();
    await expect(dialog.getByRole("radio", { name: /confirmed their staff member/ })).toHaveCount(
      0,
    );
    await atWidths(page, [320, 1440], async (width) => {
      await shoot(`reset-two-step-dialog-${String(width)}`, { fullPage: false });
    });
    await dialog.getByRole("radio", { name: "Rang the owner back" }).check();
    await expect(go).toBeEnabled();
    // A number that may be in someone else's hands: ringing it no longer counts.
    await dialog.getByRole("radio", { name: "Yes, or I'm not sure" }).check();
    await expect(go).toBeDisabled();
    await expect(dialog.getByRole("radio", { name: "Rang the owner back" })).toHaveCount(0);
    await dialog.getByRole("radio", { name: "Met in person" }).check();
    await atWidths(page, [320, 1440], async (width) => {
      await go.scrollIntoViewIfNeeded();
      await expect(go).toBeInViewport();
      await shoot(`reset-two-step-dialog-lost-${String(width)}`, { fullPage: false });
    });
    await axeClean(page);
    await go.click();
    const stepUp = page.getByRole("dialog", { name: "Confirm it's you" });
    await expect(stepUp).toContainText("This resets two-step for");
    // Changing their mind keeps the answers and resets nothing.
    await page.keyboard.press("Escape");
    await expect(stepUp).toHaveCount(0);
    await expect(dialog.getByRole("radio", { name: "Met in person" })).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("two-step-link")).toHaveText("");
  });

  test("[P5-14] reset → the password alone opens nothing → the mailed link → a new authenticator → signed in", async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
  }) => {
    // Two devices, a step-up, an enrolment and two sign-ins: Linux WebKit needs the room (KI-10).
    test.setTimeout(180_000);
    const owner = await signInAs("owner", { totp: true });
    member = owner.email;
    await forget(page);
    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto(`/admin/shops/${owner.shopId ?? ""}`);
    await page.getByTestId("two-step-reset").click();
    await page.getByRole("radio", { name: "No", exact: true }).check();
    await page.getByRole("radio", { name: "Rang the owner back" }).check();
    await page.getByTestId("two-step-reset-continue").click();
    await page
      .getByTestId("two-step-reset-step-up-code")
      .fill(authenticator(admin.totpSecret ?? "").generate());
    await page.getByTestId("two-step-reset-step-up-confirm").click();
    const link = page.getByTestId("two-step-link");
    await expect(link).toHaveText("Two-step was reset. The link is on its way.");
    await expect(page.getByTestId("shop-staff-row")).toContainText("2FA off");

    const theirs = await newClientContext(browser, baseURL ?? "");
    try {
      const p = await theirs.newPage();
      const signIn = async (): Promise<void> => {
        await p.getByLabel("Email").fill(owner.email);
        await p.getByLabel("Password").fill(owner.password ?? "");
        await p.getByRole("button", { name: "Continue" }).click();
      };
      await p.goto("/staff/sign-in");
      await signIn();
      await expect(p.getByRole("alert").filter({ hasText: "Open the link" })).toHaveText(
        "Open the link in your two-step verification email on this device, then sign in.",
      );
      await p.goto("/dashboard");
      await expect(p).toHaveURL(/\/staff\/sign-in/);

      const sent = await page.request.post("/api/test/staff-reset-mail", {
        data: { email: owner.email },
        headers: testApiHeaders(),
      });
      expect(await sent.json()).toEqual({ sent: 1 });
      const message = await mail.latestTo(owner.email);
      expect(message.subject).toBe("Set up two-step verification for Moz Rewards again");
      await p.goto(mail.firstLink(message.text) ?? "");
      await expect(p).toHaveURL(/\/staff\/invite$/);
      await expect(p.getByRole("heading", { name: "Set up two-step again" })).toBeVisible();
      await expect(p.getByTestId("invite-intro")).toContainText(owner.email);
      await expect(p.getByTestId("invite-sign-in")).not.toContainText(/invite|join/i);
      await atWidths(p, [390, 1440], async (width) => {
        await p.screenshot({
          path: `.artifacts/screens/P5-14/reset-link-page-${String(width)}--${test.info().project.name}.png`,
          fullPage: true,
          animations: "disabled",
          caret: "initial",
        });
      });
      await axeClean(p);

      await p.getByRole("link", { name: "Sign in", exact: true }).click();
      await expect(p).toHaveURL(/\/staff\/sign-in\?/);
      await signIn();
      // Straight back to the link's page, where the new authenticator is connected.
      await expect(p.getByTestId("invite-enrol")).toBeVisible({ timeout: 15_000 });
      await p.getByLabel("Confirm your password").fill(owner.password ?? "");
      await p.getByRole("button", { name: "Set up two-step verification" }).click();
      await expect(p.getByAltText("QR code for your authenticator app")).toBeVisible();
      await atWidths(p, [390, 1440], async (width) => {
        await p.screenshot({
          path: `.artifacts/screens/P5-14/reset-enrol-${String(width)}--${test.info().project.name}.png`,
          fullPage: true,
          animations: "disabled",
          caret: "initial",
        });
      });
      await p.getByText("Can't scan? Enter this key").click();
      const mine = authenticator((await p.locator("details code").innerText()).trim());
      await p.getByLabel("6-digit code").fill(mine.generate());
      await p.getByRole("button", { name: "Turn on two-step verification" }).click();

      await expect(p).toHaveURL(/\/staff\/sign-in\?reenrolled=1&returnTo=%2Fdashboard$/);
      await expect(p.getByTestId("joined-notice")).toContainText(
        "Two-step verification is set up again.",
      );
      await signIn();
      const code = p.getByLabel("6-digit code from your authenticator app");
      await code.fill(authenticator(owner.totpSecret ?? "").generate());
      await p.getByRole("button", { name: "Verify" }).click();
      await expect(p.getByText("That code didn't work.")).toBeVisible();
      await code.fill(mine.generate({ timestamp: Date.now() + 30_000 }));
      await p.getByRole("button", { name: "Verify" }).click();
      await expect(p).toHaveURL(/\/dashboard$/);
      await expect(p.getByRole("heading", { level: 1 })).toBeVisible();
    } finally {
      await theirs.close();
    }

    // The list once the link is used: two-step on, nothing left open.
    await page.reload();
    await expect(page.getByTestId("shop-staff-row")).toContainText("2FA on");
    await expect(page.getByTestId("two-step-link")).toHaveText("");
  });

  test("[P5-14] the team list says how the emailed link stands, on a phone and a desktop", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.slow(); // phone projects draw the 1440 shot too (KI-233)
    const owner = await signInAs("owner");
    member = (await signInAs("staff", { shopId: owner.shopId ?? "" })).email;
    await forget(page);
    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto(`/admin/shops/${owner.shopId ?? ""}`);
    const rows = page.getByTestId("shop-staff-row");
    await expect(rows).toHaveCount(2);
    const row = rows.filter({ hasText: "Staff" }).last();
    await row.getByTestId("two-step-reset").click();
    await page.getByRole("radio", { name: "No", exact: true }).check();
    await page.getByRole("radio", { name: "Owner confirmed their staff member" }).check();
    await page.getByTestId("two-step-reset-continue").click();
    await page
      .getByTestId("two-step-reset-step-up-code")
      .fill(authenticator(admin.totpSecret ?? "").generate());
    await page.getByTestId("two-step-reset-step-up-confirm").click();
    await expect(page.getByText("Two-step was reset. The link is on its way.")).toBeVisible();
    // Once the mail has gone, the list says until when the link works.
    const staff = await page.request.post("/api/test/staff-reset-mail", {
      data: { email: member },
      headers: testApiHeaders(),
    });
    expect(await staff.json()).toEqual({ sent: 1 });
    await page.reload();
    await expect(page.getByText(/^Two-step was reset\. The link works until /)).toBeVisible();
    await atWidths(page, [320, 1440], async (width) => {
      await shoot(`reset-two-step-team-${String(width)}`);
    });
  });
});
