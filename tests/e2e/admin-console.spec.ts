import { TOTP } from "otpauth";
import { trackRsc } from "./support/rsc";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-15 step E on the production build (plan docs/phases/P2-15-plan.md §5, §6, §10, §11 E2E): the admin Overview
 * (screen 19) renders every section for the owner and only the shared ones for a moderator; the platform cap per
 * award on Content settings is saved by the owner behind a step-up and shown, and is read-only for a moderator.
 * Screenshots 320 and 1440 (.artifacts/screens/P2-15). Every server-side rule: tests/integration/admin-overview.test.ts
 * and award-cap.test.ts; who may do what: tests/authz/overview.authz.test.ts and content.authz.test.ts.
 */

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("[P2-15] admin Overview", () => {
  test("the owner sees the KPI row, alerts, applications, activity and regions", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    // An active shop with visits, so the activity chart and regions draw (unless another spec's view within the last
    // 60 s is still cached for the owner role): their 320 layout widened the page on CI (CI 47474862246).
    const member = await newClientContext(browser, baseURL ?? "");
    const session = await member.request.post("/api/test/session", {
      data: { role: "customer" },
      headers: testApiHeaders(),
    });
    const { userId } = (await session.json()) as { userId: string };
    await member.close();
    const shop = await page.request.post("/api/test/shop", {
      data: { status: "active", programme: "sample", memberUserId: userId, visits: 2 },
      headers: testApiHeaders(),
    });
    expect(shop.ok()).toBe(true);
    await signInAs("admin_owner", { totp: true });
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    const kpis = page.getByRole("list", { name: "Key numbers" });
    for (const label of [
      "Active shops",
      "Restricted / suspended",
      "Members",
      "Visits, last 7 days",
      "Gold issued, last 7 days",
      "Applications waiting",
    ]) {
      await expect(kpis.getByText(label, { exact: true })).toBeVisible();
    }
    for (const id of [
      "overview-alerts",
      "overview-applications",
      "overview-activity",
      "overview-regions",
    ]) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    for (const width of [320, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 844 : 900 });
      await page.goto("/admin");
      await expect(page.getByTestId("overview-activity")).toBeVisible();
      await noHorizontalScroll(page);
      // P5-14 (S-01 walk): at 1280 px a tile read "Application / s waiting". A word on two lines has two boxes.
      const split = await kpis.locator("li p").evaluateAll((labels) =>
        labels.flatMap((p) => {
          const text = p.firstChild;
          if (!(text instanceof Text)) return [];
          return [...text.data.matchAll(/\S+/g)]
            .filter((m) => {
              const range = document.createRange();
              range.setStart(text, m.index);
              range.setEnd(text, m.index + m[0].length);
              return range.getClientRects().length > 1;
            })
            .map((m) => m[0]);
        }),
      );
      expect(split, `words cut in two at ${String(width)}`).toEqual([]);
      await shoot(`overview-owner-${String(width)}`, { fullPage: true });
    }
  });

  test("[P4-04] a moderator gets the shared sections and moderation alerts only: no other alerts, no applications", async ({
    page,
    signInAs,
  }) => {
    await signInAs("admin_moderator");
    await page.goto("/admin");
    await expect(page.getByRole("list", { name: "Key numbers" })).toBeVisible();
    await expect(page.getByTestId("overview-activity")).toBeVisible();
    await expect(page.getByTestId("overview-regions")).toBeVisible();
    // P4-04 plan §8: the Alerts card now carries the moderation counts for a moderator, and nothing else.
    const alerts = page.getByTestId("overview-alerts");
    await expect(alerts).toBeVisible();
    const keys = await alerts
      .locator("[data-alert]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-alert")));
    expect(
      keys.filter((k) => !["moderation-breached", "moderation-open", "appeals"].includes(k ?? "")),
    ).toEqual([]);
    await expect(page.getByTestId("overview-applications")).toHaveCount(0);
  });
});

test.describe("[P2-15] platform cap per award (C-97)", () => {
  test("the owner saves a new cap behind a step-up; out of bounds is refused in the form", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    const owner = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
    await page.goto("/admin/content");
    await expect(page.getByRole("heading", { level: 1, name: "Content settings" })).toBeVisible();
    const card = page.getByTestId("award-cap");
    const pence = card.getByTestId("award-cap-pence");
    const gold = card.getByTestId("award-cap-gold");
    // KI-20: type only once React owns the fields.
    await expect(page.locator("[data-hydrating]")).toHaveCount(0);
    await expect(pence).toBeEnabled();

    await pence.fill("0.99");
    await gold.fill("100001");
    await expect(pence).toHaveValue("0.99");
    await card.getByTestId("award-cap-save").click();
    await expect(card).toContainText("Enter an amount from £1.00 to £100,000.00.");
    await expect(card).toContainText("Enter whole gold from 1 to 100,000.");
    await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toHaveCount(0);

    // A fresh value per run (the E2E database is shared by the specs of one run).
    const pounds = 400 + Math.floor(Math.random() * 500);
    await pence.fill(`${String(pounds)}.50`);
    await gold.fill("450");
    await card.getByTestId("award-cap-save").click();
    const stepUp = page.getByRole("dialog", { name: "Confirm it's you" });
    await expect(stepUp).toBeVisible();
    await page.getByTestId("award-cap-step-up-code").fill(totp.generate());
    await page.getByTestId("award-cap-step-up-confirm").click();
    await expect(stepUp).toHaveCount(0);
    await expect(card.getByTestId("award-cap-value")).toHaveText(
      `£${String(pounds)}.50 and 450 gold`,
    );

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/admin/content");
      await expect(card.getByTestId("award-cap-value")).toBeVisible();
      await noHorizontalScroll(page);
      await shoot(`content-award-cap-${String(width)}`, { fullPage: true });
    }
  });

  test("a moderator sees the cap read-only", async ({ page, signInAs }) => {
    await signInAs("admin_moderator");
    await page.goto("/admin/content");
    const card = page.getByTestId("award-cap");
    await expect(card.getByTestId("award-cap-value")).toBeVisible();
    await expect(card.getByTestId("award-cap-read-only")).toBeVisible();
    await expect(card.getByTestId("award-cap-save")).toHaveCount(0);
  });
});

test.describe("[P3-02b] review help card (C-205)", () => {
  // One flag for the whole run, read by every review-sheet spec in every project: the E2E only ever switches it on and
  // keeps the number at 6 or more, so no other spec can see it change under it. Switching off, rolling back a failed
  // save and form errors: src/features/admin/content/review-help-card.test.tsx; every server rule:
  // tests/integration/review-help-daily.test.ts.
  test("the owner switches review help on and sets drafts per customer a day", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    await signInAs("admin_owner");
    await page.goto("/admin/content");
    const card = page.getByTestId("review-help-card");
    const toggle = card.getByRole("switch", { name: "Review help on" });
    // KI-20: act only once React owns the controls.
    await expect(page.locator("[data-hydrating]")).toHaveCount(0);
    await expect(toggle).toBeEnabled();
    const rsc = trackRsc(page);
    if ((await toggle.getAttribute("aria-checked")) !== "true") {
      const before = rsc.mark();
      await toggle.click();
      // The toast and its live-region copy carry the same words.
      await expect(page.getByText("Review help is on.").first()).toBeVisible({ timeout: 15_000 });
      await rsc.refreshed(before);
    }
    await page.reload();
    await expect(card.getByTestId("review-help-state")).toHaveText("on");
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    const field = card.getByTestId("review-help-per-user");
    await expect(field).toBeEnabled();
    await field.fill("21");
    await card.getByTestId("review-help-save").click();
    await expect(card).toContainText("Enter a whole number from 1 to 20.");
    // Other projects save at the same time (KI-211): each has its own pair of numbers, so none can find "its" number
    // already stored by another; the second of the pair is for a value an earlier run of this project left.
    const PROJECTS = ["chromium", "webkit", "pixel7", "iphone14", "desktop1440"];
    const base = 6 + Math.max(0, PROJECTS.indexOf(test.info().project.name));
    const shown = (await card.getByTestId("review-help-daily").textContent()) ?? "";
    const perUser = shown.startsWith(`${String(base)} `) ? base + 7 : base;
    await field.fill(String(perUser));
    const beforeSave = rsc.mark();
    await card.getByTestId("review-help-save").click();
    await expect(
      page.getByText(`Review help set to ${String(perUser)} drafts per customer a day.`).first(),
    ).toBeVisible({ timeout: 15_000 });
    await rsc.refreshed(beforeSave);

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.goto("/admin/content");
      await expect(card.getByTestId("review-help-daily")).toContainText("per customer a day");
      await noHorizontalScroll(page);
      await card.scrollIntoViewIfNeeded();
      await shoot(`content-review-help-${String(width)}`, { fullPage: true });
    }
  });

  test("a moderator sees the switch and the number read-only", async ({ page, signInAs }) => {
    await signInAs("admin_moderator");
    await page.goto("/admin/content");
    const card = page.getByTestId("review-help-card");
    await expect(card.getByTestId("review-help-state")).toHaveText(/^(on|off)$/);
    await expect(card.getByTestId("review-help-daily")).toContainText("per customer a day");
    await expect(card.getByTestId("review-help-read-only")).toBeVisible();
    await expect(card.getByRole("switch")).toHaveCount(0);
    await expect(card.getByTestId("review-help-save")).toHaveCount(0);
  });
});
