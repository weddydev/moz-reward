import { TOTP } from "otpauth";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Page } from "@playwright/test";

/**
 * P4-09 step H on the production build (plan docs/plans/p4-09.md §5, §6 "UI", `<script>`): platform broadcasts.
 * The admin owner composes one with the live preview (the dashboard's own banner), schedules it for tomorrow after a
 * step-up and cancels it; a broadcast delivered to the spec's own shop shows on its dashboard, above the plan banner,
 * for the owner and staff, with `<script>` kept as text. Screens: admin composer at 320 and 1440, dashboard banner at
 * 320, 390 and 1440 (.artifacts/screens/P4-09).
 *
 * Nothing here reaches another spec's shop: "Send now" would go to every shop of the run (five projects at once), so
 * the dashboard's broadcast comes from the test hook `broadcast-deliver`, which delivers to the given shop only
 * through the send's own `deliverToShops` (src/server/testing/broadcasts.ts). Each project's broadcasts are titled
 * `Test broadcast <tag> …` and dropped through `broadcasts-drop` before and after, so none holds the 5-waiting cap.
 * The server's rules: tests/integration/broadcasts.test.ts; the composer: broadcast-composer.test.tsx.
 */

const SERVER_MS = 15_000;

async function post(request: APIRequestContext, action: string, data: unknown): Promise<unknown> {
  const res = await request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.ok(), action).toBe(true);
  return res.json();
}

/**
 * The project's name in letters only ("desktop1440" → "desktopbeea"; broadcasts refuse phone-like digit runs), plus
 * one letter per test: a project runs both tests at once, and each drops only its own rows.
 */
const testTag = (letter: "c" | "d"): string =>
  test
    .info()
    .project.name.toLowerCase()
    .replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")
    .replace(/[^a-z]/g, "")
    .slice(0, 11) + letter;

const letters = (n: number): string =>
  Array.from({ length: n }, () => "bcdghjkmnpqvwxz"[Math.floor(Math.random() * 15)]).join("");

/** Tomorrow's date in the UK (YYYY-MM-DD). */
const ukTomorrow = (): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(
    new Date(Date.now() + 24 * 60 * 60 * 1000),
  );

async function noHorizontalScroll(page: Page): Promise<void> {
  // Measured once settled: Linux WebKit can hold a resize's rendering update back for seconds (KI-318, KI-10).
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      { timeout: 15_000 },
    )
    .toBeLessThanOrEqual(0);
}

test("[P4-09] the admin owner composes a broadcast with its preview, schedules it for tomorrow and cancels it", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const tag = testTag("c");
  await post(page.request, "broadcasts-drop", { tag });
  const owner = await signInAs("admin_owner", { totp: true });
  const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
  await page.goto("/admin/broadcasts");
  await expect(page.getByRole("heading", { level: 1, name: "Broadcasts" })).toBeVisible();
  // KI-20: act only once React owns the fields.
  await expect(page.locator("[data-hydrating]")).toHaveCount(0, { timeout: SERVER_MS });

  const title = `Test broadcast ${tag} ${letters(5)}`;
  await page.getByTestId("broadcast-title").fill(`  ${title}  `);
  await page
    .getByTestId("broadcast-body")
    .fill("The app may be slow tonight.\nApprovals still work.");
  // The preview is the dashboard's banner with the text as it will be stored (trimmed, line break kept).
  const preview = page.getByTestId("broadcast-preview").getByTestId("broadcast-banner");
  await expect(preview.getByTestId("broadcast-banner-title")).toHaveText(title);
  await expect(preview.getByTestId("broadcast-banner-body")).toHaveText(
    "The app may be slow tonight.\nApprovals still work.",
  );
  await expect(page.getByTestId("broadcast-lock-screens")).toContainText("Shown on lock screens");

  await page.getByRole("radio", { name: "Schedule" }).click();
  await page.getByTestId("broadcast-day").fill(ukTomorrow());
  await page.getByTestId("broadcast-time").fill("09:00");
  await page.getByTestId("broadcast-show-days").selectOption("3");

  for (const [width, height] of [
    [320, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await noHorizontalScroll(page);
    await shoot(`broadcasts-admin-${String(width)}`, { fullPage: true });
  }

  await page.getByTestId("broadcast-submit").click();
  const code = page.getByTestId("broadcast-step-up-code");
  await expect(code).toBeVisible();
  await code.fill(totp.generate());
  await page.getByTestId("broadcast-step-up-confirm").click();
  await expect(page.getByText(/^Scheduled for /).first()).toBeVisible({ timeout: SERVER_MS });

  const scheduled = page
    .getByTestId("broadcasts-scheduled")
    .getByTestId("broadcast")
    .filter({ hasText: title });
  await expect(scheduled).toHaveAttribute("data-status", "scheduled", { timeout: SERVER_MS });
  await expect(scheduled).toContainText("Sends ");
  await expect(page.getByTestId("broadcast-title")).toHaveValue("");

  await scheduled.getByTestId("broadcast-cancel").click();
  await expect(page.getByText("Cancelled. It won't be sent.").first()).toBeVisible({
    timeout: SERVER_MS,
  });
  const cancelled = page
    .getByTestId("broadcasts-cancelled")
    .getByTestId("broadcast")
    .filter({ hasText: title });
  await expect(cancelled).toHaveAttribute("data-status", "cancelled", { timeout: SERVER_MS });
  await expect(scheduled).toHaveCount(0);
  await expect(cancelled.getByTestId("broadcast-cancel")).toHaveCount(0);

  await post(page.request, "broadcasts-drop", { tag });
});

test("[P4-09] a broadcast delivered to the shop shows on its dashboard above the plan banner, for owner and staff, markup as text", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const tag = testTag("d");
  await post(page.request, "broadcasts-drop", { tag });
  // A shop in its grace period, so the owner's plan banner shows too (the broadcast sits above it).
  const { shopId } = (await post(page.request, "shop", {
    status: "grace",
    name: `Broadcast Café ${letters(5)}`,
    details: true,
    programme: "sample",
  })) as { shopId: string };
  await signInAs("owner", { shopId });
  const title = `Test broadcast ${tag} <script>window.__xss=1</script>`;
  const body = "Planned maintenance tonight.\n<img src=x onerror=window.__xss=1> stays text.";
  const delivered = (await post(page.request, "broadcast-deliver", {
    shopId,
    title,
    body,
    showDays: 3,
  })) as { shops: number };
  expect(delivered.shops).toBe(1);

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  const banner = page.getByTestId("broadcast-banner");
  await expect(banner).toHaveAttribute("role", "status");
  await expect(banner.getByTestId("broadcast-banner-title")).toHaveText(title);
  await expect(banner.getByTestId("broadcast-banner-body")).toHaveText(body);
  // Kept as text: no element made from it, and nothing ran.
  await expect(banner.locator("script, img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __xss?: unknown }).__xss)).toBeUndefined();
  // Above the owner's plan banner.
  const plan = page.getByTestId("plan-banner");
  await expect(plan).toBeVisible();
  expect(
    await banner.evaluate(
      (b, p) => Boolean(b.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING),
      await plan.elementHandle(),
    ),
  ).toBe(true);

  for (const [width, height] of [
    [320, 844],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await noHorizontalScroll(page);
    await shoot(`broadcasts-dashboard-${String(width)}`, { fullPage: false });
  }

  // Staff of the same shop see it too (the plan banner is the owner's alone).
  const staff = await newClientContext(browser, baseURL ?? "");
  try {
    const res = await staff.request.post("/api/test/session", {
      data: { role: "staff", shopId },
      headers: testApiHeaders(),
    });
    expect(res.status()).toBe(200);
    const staffPage = await staff.newPage();
    await staffPage.goto("/dashboard");
    await expect(staffPage.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(staffPage.getByTestId("broadcast-banner-title")).toHaveText(title);
    await expect(staffPage.getByTestId("plan-banner")).toHaveCount(0);
    expect(await staffPage.evaluate(() => (window as { __xss?: unknown }).__xss)).toBeUndefined();
  } finally {
    await staff.close();
  }

  // Another shop's dashboard shows nothing of it.
  const other = await newClientContext(browser, baseURL ?? "");
  try {
    await other.request.post("/api/test/session", {
      data: { role: "owner" },
      headers: testApiHeaders(),
    });
    const otherPage = await other.newPage();
    await otherPage.goto("/dashboard");
    await expect(otherPage.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(otherPage.getByTestId("broadcast-banner")).toHaveCount(0);
  } finally {
    await other.close();
  }

  await post(page.request, "broadcasts-drop", { tag });
});
