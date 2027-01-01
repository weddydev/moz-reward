import { execFileSync } from "node:child_process";
import { TOTP } from "otpauth";
import { expectTabFocusClearOfDock } from "./support/occlusion";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Browser, BrowserContext, Page, Request } from "@playwright/test";

/**
 * P4-08 step G on the production build (plan docs/plans/p4-08.md §4, §6, §7 "UI"): the fraud monitor's list and flag
 * page. The admin owner reverses a receipt flag's award behind a TOTP step-up, the worker's step finishes it and the
 * customer's inbox says so; support suspends a team member (step-up), contacts the shop and suspends the customer; a
 * moderator gets the review outcomes only and dismisses with a note; a second admin's dismissal makes the first one's
 * void a CONFLICT; an `action_failed` flag (a void, a message to the shop) shows its state and Retry. The Overview's Fraud flags tile (owner,
 * moderator; never finance). Screenshots of the list and the flag page at 320 and 1440 (.artifacts/screens/P4-08).
 * Every server rule, refusal and audit row: tests/integration/fraud-monitor.test.ts, tests/authz/fraud.authz.test.ts.
 */

const SERVER_MS = 15_000;

type Seed = {
  shopId: string;
  shopName: string;
  receiptNumber: number;
  flags: { receipt: string; staff: string; game: string; failed: string; failedContact: string };
};

async function customerContext(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; userId: string }> {
  const context = await newClientContext(browser, baseURL);
  const res = await context.request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return { context, userId: ((await res.json()) as { userId: string }).userId };
}

async function seedFlags(request: APIRequestContext, customerUserId: string): Promise<Seed> {
  const res = await request.post("/api/test/fraud-flags", {
    data: { customerUserId, shopName: `Watchful Bakery ${String(Date.now()).slice(-6)}` },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as Seed;
}

/**
 * The worker's step for the flag's pending action: the real job in its own worker process (the E2E server runs no
 * worker, and the web process has no worker pool, P0-20).
 */
function runJob(flagId: string): void {
  execFileSync(
    "pnpm",
    [
      "exec",
      "tsx",
      "--import",
      "./scripts/server-only-hook.mjs",
      "tests/e2e/support/fraud-flag-job-run.ts",
      flagId,
    ],
    { env: process.env, stdio: ["ignore", "ignore", "inherit"], timeout: 60_000 },
  );
}

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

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
): Promise<void> {
  const before = page.viewportSize();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    if ((await page.getByTestId("fraud-flag-layout").count()) > 0) await flagLayout(page, width);
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

/**
 * [P4-C close] design MEDIUM 2: on a phone the flag's actions come right after the evidence (before the records and
 * history); from lg they sit in the right column level with the evidence, as before.
 */
async function flagLayout(page: Page, width: number): Promise<void> {
  const box = async (id: string) => {
    const b = await page.getByTestId(id).boundingBox();
    expect(b, id).not.toBeNull();
    return b ?? { x: 0, y: 0, width: 0, height: 0 };
  };
  const evidence = await box("fraud-evidence");
  const actions = await box("fraud-flag-actions-column");
  const records = await box("fraud-records");
  const history = await box("fraud-history");
  if (width >= 1024) {
    expect(actions.x).toBeGreaterThanOrEqual(evidence.x + evidence.width);
    expect(Math.abs(actions.y - evidence.y)).toBeLessThanOrEqual(1);
    expect(records.y).toBeGreaterThanOrEqual(evidence.y + evidence.height);
    expect(Math.abs(records.x - evidence.x)).toBeLessThanOrEqual(1);
  } else {
    expect(actions.y).toBeGreaterThanOrEqual(evidence.y + evidence.height);
    expect(records.y).toBeGreaterThanOrEqual(actions.y + actions.height);
  }
  expect(history.y).toBeGreaterThanOrEqual(records.y + records.height);
}

/** A fresh code that isn't the current one (a wrong code). */
const wrongCode = (totp: TOTP): string => (totp.generate() === "000000" ? "111111" : "000000");

test.describe("[P4-08] fraud monitor", () => {
  test.describe.configure({ timeout: 120_000 });

  test("admin owner: list → receipt flag → reverse with step-up → reversed, and the customer is told", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const customer = await customerContext(browser, baseURL ?? "");
    const seed = await seedFlags(page.request, customer.userId);
    const owner = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });

    // The list, filtered to this shop (the E2E database holds every other spec's flags).
    await page.goto(`/admin/fraud?shop=${seed.shopId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Fraud monitor" })).toBeVisible();
    await expect(page.getByTestId("fraud-shop")).toContainText(seed.shopName);
    const rows = page.getByTestId("fraud-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: "Award far above the shop's average" })).toContainText(
      "Open",
    );
    await shootWidths(page, shoot, "fraud-list");

    // Severity filter through the form: only the high flag stays.
    await page.goto(`/admin/fraud?shop=${seed.shopId}&severity=high`);
    await expect(rows).toHaveCount(1);
    await rows.getByTestId("fraud-link").click();
    await expect(page).toHaveURL(new RegExp(`/admin/fraud/${seed.flags.receipt}$`));
    await expect(
      page.getByRole("heading", { level: 1, name: "Award far above the shop's average" }),
    ).toBeVisible({ timeout: SERVER_MS });
    await expect(page.getByTestId("fraud-evidence-lines")).toContainText("8.0×");
    await expect(page.getByTestId("fraud-receipt")).toHaveText(
      `No. ${String(seed.receiptNumber)} · not reversed`,
    );
    await expect(page.getByTestId("fraud-customer-link")).toBeVisible();
    // Reverse fits a receipt flag; a void doesn't.
    await expect(page.getByTestId("fraud-void")).toHaveCount(0);
    await shootWidths(page, shoot, "fraud-flag");

    await page.getByTestId("fraud-reverse").click();
    await expect(page.getByTestId("reverse-confirm")).toBeDisabled();
    await page.getByTestId("reverse-reason").selectOption("mistake");
    await page.getByTestId("reverse-confirm").click();
    const code = page.getByTestId("fraud-step-up-code");
    await expect(code).toBeFocused();
    await shoot("fraud-step-up", { fullPage: false });
    await code.fill(wrongCode(totp));
    await page.getByTestId("fraud-step-up-confirm").click();
    await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toContainText(
      "That code didn't work.",
    );
    await code.fill(totp.generate());
    await page.getByTestId("fraud-step-up-confirm").click();
    await expect(toasts(page).getByText("Reversal requested.", { exact: false })).toBeVisible();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Reversal in progress");
    await expect(page.getByTestId("fraud-actions")).toHaveCount(0);

    runJob(seed.flags.receipt);
    await page.reload();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Award reversed", {
      timeout: SERVER_MS,
    });
    await expect(page.getByTestId("fraud-receipt")).toHaveText(
      `No. ${String(seed.receiptNumber)} · reversed`,
    );
    await expect(page.getByTestId("fraud-history")).toContainText("You");

    // The customer's inbox has the reversal notice (the shared reversal core, PRODUCT §5).
    const inbox = await customer.context.newPage();
    await inbox.goto("/notifications");
    await expect(inbox.getByText("Award reversed").first()).toBeVisible({ timeout: SERVER_MS });
    await customer.context.close();
  });

  test("support: suspend a team member (step-up), contact the shop, suspend the customer", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const customer = await customerContext(browser, baseURL ?? "");
    await customer.context.close();
    const seed = await seedFlags(page.request, customer.userId);
    const support = await signInAs("admin_support", { totp: true });
    const totp = new TOTP({ secret: support.totpSecret ?? "", digits: 6, period: 30 });

    await page.goto(`/admin/fraud/${seed.flags.staff}`);
    await expect(page.getByTestId("fraud-evidence-lines")).toContainText(
      "6 awards by one team member to this customer",
      { timeout: SERVER_MS },
    );
    // Reverse is for receipt flags only.
    await expect(page.getByTestId("fraud-reverse")).toHaveCount(0);
    await page.getByTestId("fraud-suspend-staff").click();
    await page.getByTestId("suspend-staff-confirm").click();
    await page.getByTestId("fraud-step-up-code").fill(totp.generate());
    await page.getByTestId("fraud-step-up-confirm").click();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Suspension in progress");
    runJob(seed.flags.staff);
    await page.reload();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Team member suspended", {
      timeout: SERVER_MS,
    });

    // Contact the shop on the game flag: the message is kept on the flag and shown in its history.
    await page.goto(`/admin/fraud/${seed.flags.game}`);
    await page.getByTestId("fraud-contact").click({ timeout: SERVER_MS });
    const dialog = page.getByRole("dialog", { name: /^Message / });
    await expect(dialog).toContainText("Don't include customer names.");
    await page.getByTestId("contact-reason").fill("Please check receipt timings from last week.");
    await shoot("fraud-contact-dialog", { fullPage: false });
    await page.getByTestId("contact-confirm").click();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Shop contacted");
    await expect(page.getByTestId("fraud-contact-message")).toHaveText(
      "Please check receipt timings from last week.",
    );

    // Suspend the customer on the receipt flag: P2-13's block, its reason rule (10+ characters) in the dialog.
    await page.goto(`/admin/fraud/${seed.flags.receipt}`);
    await page.getByTestId("fraud-suspend-customer").click({ timeout: SERVER_MS });
    await page.getByTestId("suspend-customer-reason").fill("Too short");
    await expect(page.getByTestId("suspend-customer-confirm")).toBeDisabled();
    await page
      .getByTestId("suspend-customer-reason")
      .fill("Repeated awards confirmed with the shop.");
    await page.getByTestId("suspend-customer-confirm").click();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Customer suspended");
  });

  test("moderator: review outcomes only; dismiss needs a note; a second admin's dismissal makes a void a CONFLICT", async ({
    page,
    browser,
    baseURL,
    signInAs,
  }) => {
    const customer = await customerContext(browser, baseURL ?? "");
    await customer.context.close();
    const seed = await seedFlags(page.request, customer.userId);
    await signInAs("admin_owner");
    await page.goto(`/admin/fraud/${seed.flags.game}`);
    await expect(page.getByTestId("fraud-void")).toBeVisible({ timeout: SERVER_MS });

    // A moderator, in their own browser, opens the same flag: Dismiss and Confirm only, no customer link.
    const mod = await newClientContext(browser, baseURL ?? "");
    const session = await mod.request.post("/api/test/session", {
      data: { role: "admin_moderator" },
      headers: testApiHeaders(),
    });
    expect(session.ok()).toBe(true);
    const modPage = await mod.newPage();
    await modPage.goto(`/admin/fraud/${seed.flags.game}`);
    await expect(modPage.getByTestId("fraud-dismiss")).toBeVisible({ timeout: SERVER_MS });
    await expect(modPage.getByTestId("fraud-confirm")).toBeVisible();
    for (const act of ["reverse", "void", "suspend-customer", "suspend-staff", "contact", "retry"])
      await expect(modPage.getByTestId(`fraud-${act}`)).toHaveCount(0);
    await expect(modPage.getByTestId("fraud-customer-link")).toHaveCount(0);
    await expect(modPage.getByTestId("fraud-records")).toContainText("A customer account");

    await modPage.getByTestId("fraud-dismiss").click();
    await expect(modPage.getByTestId("dismiss-confirm")).toBeDisabled();
    await modPage.getByTestId("dismiss-reason").fill("Fast tapper; the scores are plausible.");
    await modPage.getByTestId("dismiss-confirm").click();
    await expect(modPage.getByTestId("fraud-flag-status")).toHaveText("Dismissed");
    // It is on the Dismissed tab now.
    await modPage.goto(`/admin/fraud?status=dismissed&shop=${seed.shopId}`);
    await expect(modPage.getByTestId("fraud-row")).toHaveCount(1, { timeout: SERVER_MS });
    await mod.close();

    // The owner's page was opened before: the void is refused, said in the dialog.
    await page.getByTestId("fraud-void").click();
    await page.getByTestId("void-confirm").click();
    await expect(page.getByRole("dialog", { name: "Void this game?" })).toContainText(
      "Already handled by another admin.",
    );
  });

  test("P4-C close QA (WCAG 2.4.11): at 320 the keyboard reaches 'Confirm, no action' clear of the dock", async ({
    page,
    browser,
    baseURL,
    signInAs,
  }) => {
    test.skip(
      test.info().project.name !== "chromium",
      "keyboard focus scrolling; one desktop browser",
    );
    const customer = await customerContext(browser, baseURL ?? "");
    await customer.context.close();
    const seed = await seedFlags(page.request, customer.userId);
    await signInAs("admin_owner");
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/admin/fraud/${seed.flags.receipt}`);
    const confirm = page.getByTestId("fraud-confirm");
    await expect(confirm).toBeVisible({ timeout: SERVER_MS });
    await expectTabFocusClearOfDock(confirm);
  });

  test("an action_failed flag shows its state and Retry; the retry goes back to pending and the worker finishes it", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const customer = await customerContext(browser, baseURL ?? "");
    await customer.context.close();
    const seed = await seedFlags(page.request, customer.userId);
    await signInAs("admin_owner");
    await page.goto(`/admin/fraud?status=confirmed&shop=${seed.shopId}`);
    const row = page.locator(`[data-testid="fraud-row"][data-flag-id="${seed.flags.failed}"]`);
    await expect(row).toHaveAttribute("data-failed", "");
    await expect(row.getByTestId("fraud-status")).toHaveText("Action failed");

    await page.goto(`/admin/fraud/${seed.flags.failed}`);
    await expect(page.getByTestId("fraud-failed-note")).toContainText("voiding the game", {
      timeout: SERVER_MS,
    });
    await shoot("fraud-action-failed", { fullPage: true });
    await page.getByTestId("fraud-retry").click();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Void in progress");
    runJob(seed.flags.failed);
    await page.reload();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Game voided", {
      timeout: SERVER_MS,
    });
    await expect(page.getByTestId("fraud-retry")).toHaveCount(0);
  });

  test("[P5-14] a message that never reached the shop shows as failed; support sends it again with no code", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    const customer = await customerContext(browser, baseURL ?? "");
    await customer.context.close();
    const seed = await seedFlags(page.request, customer.userId);
    await signInAs("admin_support");
    await page.goto(`/admin/fraud/${seed.flags.failedContact}`);
    await expect(page.getByTestId("fraud-failed-note")).toContainText(
      "sending the message to the shop",
      { timeout: SERVER_MS },
    );
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Action failed");
    const message = page.getByTestId("fraud-contact-message");
    await expect(message).toHaveText("Please check last week's receipts.");
    await shoot("fraud-contact-failed", { fullPage: true });
    await page.getByTestId("fraud-retry").click();
    await expect(
      toasts(page).getByText("Sending the message again.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Shop contacted");
    runJob(seed.flags.failedContact);
    await page.reload();
    await expect(page.getByTestId("fraud-flag-status")).toHaveText("Shop contacted", {
      timeout: SERVER_MS,
    });
    await expect(message).toHaveText("Please check last week's receipts.");
    await expect(page.getByTestId("fraud-failed-note")).toHaveCount(0);
    await expect(page.getByTestId("fraud-retry")).toHaveCount(0);
  });

  test("the Overview's Fraud flags tile: a moderator's, linked to the list by severity; never finance's", async ({
    page,
    signInAs,
    shoot,
  }) => {
    await signInAs("admin_moderator");
    await page.goto("/admin");
    const tile = page.getByTestId("overview-fraud");
    await expect(tile).toBeVisible({ timeout: SERVER_MS });
    await expect(tile.locator('[data-severity="high"] a')).toHaveAttribute(
      "href",
      "/admin/fraud?severity=high",
    );
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await tile.scrollIntoViewIfNeeded();
      await shoot(`overview-fraud-tile-${String(width)}`, { fullPage: false });
    }
    await tile.getByRole("link", { name: "Open the monitor" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Fraud monitor" })).toBeVisible({
      timeout: SERVER_MS,
    });

    await signInAs("admin_finance");
    await page.goto("/admin");
    await expect(page.getByTestId("overview-activity")).toBeVisible({ timeout: SERVER_MS });
    await expect(page.getByTestId("overview-fraud")).toHaveCount(0);
  });
});

test.describe("[P4-08] points request location (H2, design check M5)", () => {
  async function seedShop(request: APIRequestContext, userId: string, name: string) {
    const res = await request.post("/api/test/shop", {
      data: { status: "active", name, details: true, programme: "sample", memberUserId: userId },
      headers: testApiHeaders(),
    });
    expect(res.ok()).toBe(true);
    return ((await res.json()) as { shopId: string }).shopId;
  }

  /** The server-action bodies the page posts (a points request carries its idempotency key). */
  function requestBodies(page: Page): string[] {
    const bodies: string[] = [];
    page.on("request", (r: Request) => {
      if (r.method() === "POST" && r.headers()["next-action"]) {
        const body = r.postData() ?? "";
        if (body.includes("idempotencyKey")) bodies.push(body);
      }
    });
    return bodies;
  }

  test("no position unless tapped; the line is visible; a refused permission still sends the request", async ({
    page,
    signInAs,
    shoot,
  }) => {
    // Two shop pages, three viewport shots and two requests: Linux WebKit needs more than the default (KI-10).
    test.setTimeout(90_000);
    // Geolocation is spied on, and refuses (permission denied) when asked.
    await page.addInitScript(() => {
      const w = window as unknown as { __geoCalls: number };
      w.__geoCalls = 0;
      Object.defineProperty(Geolocation.prototype, "getCurrentPosition", {
        configurable: true,
        value(_ok: PositionCallback, fail?: PositionErrorCallback | null) {
          w.__geoCalls += 1;
          fail?.({ code: 1, message: "denied" } as GeolocationPositionError);
        },
      });
    });
    const geoCalls = () =>
      page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls);
    const me = await signInAs("customer");
    const first = await seedShop(page.request, me.userId, "Quiet Corner Café");
    const second = await seedShop(page.request, me.userId, "Far Field Deli");
    const bodies = requestBodies(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/shops/${first}`);
    const line = page.getByTestId("request-location");
    await expect(line).toContainText("Add my location so the shop can check");
    await expect(line).toContainText("Optional.");
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await line.scrollIntoViewIfNeeded();
      await shoot(`request-location-${String(width)}`, { fullPage: false });
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // Not tapped: the request goes without a position and the browser is never asked.
    await page.getByTestId("request-points").click();
    await expect(page.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toMatch(/position|"lat"|"lng"|accuracy/);
    expect(await geoCalls()).toBe(0);

    // Tapped, permission refused: said, and the request still goes, without a position.
    await page.goto(`/shops/${second}`);
    await page.getByTestId("request-location-add").click();
    await expect(page.getByTestId("request-location")).toContainText(
      "Location not available. You can still send the request.",
    );
    expect(await geoCalls()).toBe(1);
    await page.getByTestId("request-points").click();
    await expect(page.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toMatch(/position|"lat"|"lng"|accuracy/);
  });
});

test.describe("[P4-08] paused game (FOLLOWUPS P4-B close S3)", () => {
  test("while `game_paused` is on, /game and its leaderboard are not found and the Wallet hides the game card", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const res = await page.request.post("/api/test/shop", {
      data: { status: "active", name: "Paused Game Café", memberUserId: me.userId },
      headers: testApiHeaders(),
    });
    expect(res.ok()).toBe(true);
    // Not paused: the card is there (so its absence below is the flag's doing).
    await page.goto("/wallet");
    await expect(page.getByTestId("wallet-game-card").first()).toBeAttached({
      timeout: SERVER_MS,
    });

    // Paused for this page's requests only (the flag is global; other specs keep playing).
    await page.setExtraHTTPHeaders({ ...testApiHeaders(), "x-test-flags": "game_paused" });
    // The portal shell has streamed by the time the page says not found, so the status stays 200 (KI-354).
    for (const path of ["/game", "/game/leaderboard"]) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { level: 1, name: "We can't find that page" }),
        path,
      ).toBeVisible({ timeout: SERVER_MS });
      await expect(page.getByTestId("game")).toHaveCount(0);
    }
    await page.goto("/wallet");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: SERVER_MS });
    await expect(page.getByTestId("wallet-game-card")).toHaveCount(0);
  });
});
