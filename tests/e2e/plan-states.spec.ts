import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Browser, BrowserContext, Page, Request } from "@playwright/test";

// P2-10 journey 11 (TESTING §5 #11) on the production build: the shop's plan expiry is moved against the real
// clock (`/api/test/shop-plan`, the test clock) so its state goes active → expiring → grace → restricted. Every
// dashboard read and server check uses the effective state (the dates at now), so the owner's banner and the
// Settings plan card follow each step, and restricted makes Settings, the staff invite and the other edits
// read-only (controls disabled with the reason, the server refusing a forced attempt) while an approval and a
// redeem still work (PRODUCT §15). A renewal (a later expiry) puts it back to active at once. The 07:00 job that
// stores the state and sends the reminders is covered by tests/integration/plan-states.test.ts (injected clock;
// the E2E web process has no worker pool, P0-20). Banners at 320/390/1440 (.artifacts/screens/P2-10).

test.use({ realtime: true });
const SHOP = "Brew & Bloom Café";
/** A decision or a confirm under parallel workers on a laptop can take seconds (alone: ~0.1 s). */
const SERVER_MS = 15_000;
const LAPSED = "Your plan has lapsed, so this is paused. Renew your plan to switch it back on.";
const CODE = /^[2-9A-HJKMNP-TV-Z]{6}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The toast stack; the Settings "Notifications" card is a region too, named by its heading (settings.spec). */
const toasts = (page: Page) => page.locator('[aria-label="Notifications"]');

/** `2026-12-17` → `17 Dec 2026`, as the app writes a UK day. */
function ukDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${String(d)} ${MONTHS[(m ?? 1) - 1] ?? ""} ${String(y)}`;
}

/** `iso` plus `days` (calendar arithmetic on the UK day, like the app's `addDays`). */
function plusDays(iso: string, days: number): string {
  const at = new Date(`${iso}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The test clock: the plan now expires `expiresInDays` UK days from today. Returns that UK day. */
async function movePlan(
  request: APIRequestContext,
  shopId: string,
  expiresInDays: number,
): Promise<string> {
  const res = await request.post("/api/test/shop-plan", {
    data: { shopId, expiresInDays },
    headers: testApiHeaders(),
  });
  expect(res.status(), "shop-plan").toBe(200);
  return ((await res.json()) as { expiresOn: string }).expiresOn;
}

/** The member's phone, signed in. */
async function memberDevice(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page; userId: string }> {
  const context = await newClientContext(browser, baseURL);
  const res = await context.request.post("/api/test/session", {
    data: { role: "customer" },
    headers: testApiHeaders(),
  });
  expect(res.status(), "test session").toBe(200);
  const { userId } = (await res.json()) as { userId: string };
  return { context, page: await context.newPage(), userId };
}

/**
 * KI-52: a `goto` while a server action's POST is still open (its response streams the revalidated page after the
 * result the UI shows) or a router refresh is still loading cancels it, and WebKit raises "TypeError: Load failed"
 * (spec-repeat 47583757124: the redeem confirm's POST to /dashboard/requests, cancelled by the next `goto`).
 * `settled()` waits until no action POST (`Next-Action` header) and no refresh (an `_rsc=` request that isn't a
 * prefetch) is left open. Attach it before the first action so every request is seen.
 */
function trackServerWork(page: Page): { settled: () => Promise<void> } {
  const open = new Set<Request>();
  page.on("request", (r) => {
    const headers = r.headers();
    const action = r.method() === "POST" && headers["next-action"] !== undefined;
    const refresh = r.url().includes("_rsc=") && !headers["next-router-prefetch"];
    if (action || refresh) open.add(r);
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  return {
    settled: async () => {
      await expect.poll(() => open.size, { timeout: SERVER_MS }).toBe(0);
    },
  };
}

async function hydrated(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The banner at 1440, 390 and 320 (customer-facing widths; the owner runs the shop from a phone too). */
async function shootBanner(page: Page, shoot: (name: string) => Promise<string>, name: string) {
  const banner = page.getByTestId("plan-banner");
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [320, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(banner).toBeInViewport();
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("[P2-10][J11] plan expiry → grace → restricted follows PRODUCT §15: banners, read-only edits, approvals and redeems still work, renewal back to active", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(180_000);
  const server = trackServerWork(page);
  const member = await memberDevice(browser, baseURL ?? "");
  try {
    // A shop with the sample programme: the member's reward is ready (one approved visit filled the ingot) and one
    // open request waits on the queue.
    const seeded = await page.request.post("/api/test/shop", {
      data: {
        status: "active",
        name: SHOP,
        details: true,
        programme: "sample",
        memberUserId: member.userId,
        member: { purchaseCount: 9, progressGold: 950, lastVisitDaysAgo: 2 },
        visits: 1,
        openRequests: 1,
      },
      headers: testApiHeaders(),
    });
    expect(seeded.ok()).toBe(true);
    const { shopId } = (await seeded.json()) as { shopId: string };
    await signInAs("owner", { shopId });
    const banner = page.getByTestId("plan-banner");

    // Active (40 days left): no banner; the plan card shows the type and the renewal date.
    const active = await movePlan(page.request, shopId, 40);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await page.goto("/dashboard/settings");
    await expect(page.getByTestId("settings-plan-status")).toHaveAttribute("data-status", "active");
    await expect(page.getByTestId("settings-plan-dates")).toHaveText(
      `Monthly plan · ends on ${ukDay(active)}`,
    );
    await expect(page.getByTestId("plan-lock")).toHaveCount(0);

    // Expiring (10 days left).
    const expiring = await movePlan(page.request, shopId, 10);
    await page.goto("/dashboard");
    await expect(banner).toHaveAttribute("data-tone", "warning");
    await expect(banner).toContainText(`Your plan ends on ${ukDay(expiring)}`);
    await expect(banner).toContainText("10 days left.");
    await shootBanner(page, shoot, "banner-expiring");

    // Grace (ended 3 days ago): read-only from the 8th day after the expiry.
    const grace = await movePlan(page.request, shopId, -3);
    await page.reload();
    await expect(banner).toHaveAttribute("data-tone", "warning");
    await expect(banner).toContainText(`Your plan ended on ${ukDay(grace)}`);
    await expect(banner).toContainText(`read-only from ${ukDay(plusDays(grace, 8))}`);
    // The sidebar's plan footer agrees with the banner (P2-B close QA minor 1: it read the stored status).
    const footer = page.locator('[data-portal-nav="side"] [data-plan-status]');
    await expect(footer).toHaveAttribute("data-plan-status", "grace");
    await expect(footer).toContainText("Ended: grace period");
    await shootBanner(page, shoot, "banner-grace");

    // Restricted (ended 10 days ago): the stored status still says grace (no job ran); the effective state counts.
    const restricted = await movePlan(page.request, shopId, -10);
    await page.reload();
    await expect(banner).toHaveAttribute("data-tone", "danger");
    await expect(banner).toContainText("Your dashboard is read-only");
    await expect(banner).toContainText(`Your plan ended on ${ukDay(restricted)}`);
    await expect(footer).toHaveAttribute("data-plan-status", "restricted");
    await shootBanner(page, shoot, "banner-restricted");

    // Settings: read-only with the reason; the plan card says Restricted and when it ended.
    await page.goto("/dashboard/settings");
    await hydrated(page);
    await expect(page.getByTestId("plan-lock")).toContainText(LAPSED);
    await expect(page.getByTestId("settings-plan-status")).toHaveAttribute(
      "data-status",
      "restricted",
    );
    await expect(page.getByTestId("settings-plan-dates")).toHaveText(
      `Monthly plan · ended on ${ukDay(restricted)}`,
    );
    const profileSave = page.getByTestId("settings-profile-save");
    await expect(profileSave).toBeDisabled();
    await expect(page.getByTestId("settings-profile").getByRole("textbox").first()).toBeDisabled();
    await page.setViewportSize({ width: 320, height: 640 });
    await noHorizontalScroll(page);
    await shoot("settings-restricted-320");
    await page.setViewportSize({ width: 1440, height: 900 });
    await shoot("settings-restricted-1440");
    // The server is the wall: a save forced past the disabled form is refused with the same reason.
    await page.evaluate(() => {
      const locked = document.querySelector<HTMLFieldSetElement>("fieldset[data-plan-locked]");
      if (locked) locked.disabled = false;
    });
    await profileSave.click();
    await expect(toasts(page)).toContainText(LAPSED, { timeout: SERVER_MS });
    await server.settled();

    // Staff: the invite is paused (disabled with the reason; React ignores a click on a disabled-prop button, so
    // the server's refusal of `inviteStaffAction` is proven in tests/integration/plan-guard.test.ts). Removing
    // access is never paused: Deactivate and Transfer stay usable.
    await page.goto("/dashboard/staff");
    await hydrated(page);
    await expect(page.getByTestId("plan-lock")).toContainText(LAPSED);
    await expect(page.getByTestId("staff-invite-open")).toBeDisabled();

    // Still allowed when restricted: approving a visit…
    await page.goto("/dashboard");
    await expect(page.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open");
    const queue = page.getByTestId("overview-queue");
    await queue.getByRole("button", { name: "Approve Member 1" }).click();
    await page.getByTestId("approve-form").getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(/Approved: \+\d+ gold for Member 1\./, {
      timeout: SERVER_MS,
    });
    await page.getByTestId("approve-printed").getByTestId("approve-done").click();
    // The approve's action POST and the refresh it queues finish before the next `goto` (KI-52).
    await server.settled();

    // …and redeeming a reward: the member shows a code, the owner confirms it.
    await member.page.goto(`/vault/${shopId}`);
    const ready = member.page.getByTestId("vault-rewards").getByTestId("reward-ready");
    await ready.first().getByTestId("reward-redeem").click();
    const sheet = member.page.getByTestId("redeem-sheet");
    await sheet.getByTestId("redeem-button").click();
    const digits = member.page.getByTestId("redeem-code").getByRole("img");
    await expect(digits).toHaveAttribute("aria-label", /^Redeem code( [2-9A-HJKMNP-TV-Z]){6}$/, {
      timeout: SERVER_MS,
    });
    const code = ((await digits.getAttribute("aria-label")) ?? "")
      .replace("Redeem code", "")
      .replace(/\s/g, "");
    expect(code).toMatch(CODE);
    await page.goto("/dashboard/requests");
    await hydrated(page);
    const field = page.getByTestId("redeem-confirm-code");
    await expect(field).toBeEnabled();
    await field.fill(code);
    await page.getByTestId("redeem-confirm-submit").click();
    await expect(page.getByTestId("redeem-confirmed")).toContainText("Redeemed:", {
      timeout: SERVER_MS,
    });
    // "Redeemed:" shows from the action's result while its POST still streams the revalidated page (KI-52).
    await server.settled();

    // A renewal (the expiry 30 days on): active at once, banner and lock gone.
    const renewed = await movePlan(page.request, shopId, 30);
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await expect(footer).toHaveAttribute("data-plan-status", "active");
    await page.goto("/dashboard/settings");
    await expect(page.getByTestId("plan-lock")).toHaveCount(0);
    // Hydration can take longer than an expect's 5 s on CI WebKit (iphone14, CI 49079708904): Save is off until then.
    await hydrated(page);
    await expect(page.getByTestId("settings-profile-save")).toBeEnabled();
    await expect(page.getByTestId("settings-plan-dates")).toHaveText(
      `Monthly plan · ends on ${ukDay(renewed)}`,
    );
  } finally {
    await member.context.close();
  }
});
