import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/**
 * P3-10 (journey 8) on the production build: the suggestion runs draft birthdays and a win-back for opted-in, unmuted
 * members only; staff read the inbox with no actions; the owner edits and sends one, skips one, and sends one to a
 * member who muted the shop since (not sent, said plainly). Only the sent one reaches its member. Cycles, the 60-day
 * rule, DST days and the authz walls are the unit and integration suites'.
 */
const SERVER_MS = 15_000;
const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

/** A customer's phone, signed in, with a profile. */
async function phone(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page; userId: string }> {
  const context = await newClientContext(browser, baseURL);
  const res = await context.request.post("/api/test/session", {
    data: { role: "customer", profile: true },
    headers: testApiHeaders(),
  });
  expect(res.status(), "test session").toBe(200);
  const { userId } = (await res.json()) as { userId: string };
  return { context, page: await context.newPage(), userId };
}

const hydrated = (page: Page) =>
  page.waitForFunction(
    () =>
      document.documentElement.dataset.hydrated === "true" &&
      !document.querySelector("[data-hydrating]"),
  );

async function atSizes(
  page: Page,
  sizes: readonly (readonly [number, number])[],
  shot: (w: number) => Promise<unknown>,
): Promise<void> {
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shot(w);
  }
}

test("[P3-10] [J8] send one, skip one: only the sent one reaches its member; muted or not opted in gets nothing", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(180_000);
  const amira = await phone(browser, baseURL ?? "");
  const cara = await phone(browser, baseURL ?? "");
  try {
    const tag = unique();
    const { shopId } = await post<{ shopId: string }>(page, "shop", {
      status: "active",
      name: `Brew & Bloom ${tag}`,
      details: true,
      programme: "sample",
    });
    const member = (body: Record<string, unknown>) =>
      post<{ userId: string; membershipId: string }>(page, "suggestion-member", {
        shopId,
        joinedDaysAgo: 200,
        lastVisitDaysAgo: 10,
        birthdayInDays: null,
        optIn: true,
        ...body,
      });
    const names = {
      amira: `Amira Khan ${tag}`,
      ben: `Ben Taylor ${tag}`,
      cara: `Cara Lewis ${tag}`,
      dev: `Dev Patel ${tag}`,
    };
    await member({ userId: amira.userId, name: names.amira, birthdayInDays: 3 });
    const ben = await member({ name: names.ben, lastVisitDaysAgo: 75 });
    await member({ userId: cara.userId, name: names.cara, birthdayInDays: 5 });
    // Not opted in: a birthday this week and 120 days away, and still no draft of either kind.
    const dev = await member({
      name: names.dev,
      birthdayInDays: 2,
      lastVisitDaysAgo: 120,
      optIn: false,
    });
    expect(await post(page, "suggestion-jobs", { shopId })).toEqual({ birthday: 2, winback: 1 });

    // Staff: the same inbox, read-only.
    await signInAs("staff", { shopId });
    await page.goto("/dashboard/suggestions");
    await hydrated(page);
    await expect(page.getByTestId("suggestions-read-only")).toBeVisible();
    await expect(page.getByTestId("suggestion")).toHaveCount(3);
    await expect(page.getByTestId("suggestion-actions")).toHaveCount(0);
    await expect(page.getByTestId("suggestion-settings")).toHaveCount(0);
    await expect(page.getByText(names.dev)).toHaveCount(0);

    // Owner: Overview's preview, then the inbox.
    await signInAs("owner", { shopId });
    await page.goto("/dashboard");
    await hydrated(page);
    const preview = page.getByTestId("overview-suggestions");
    await expect(preview.locator('[data-kind="birthday"]')).toContainText("2 birthdays this week");
    await expect(preview.locator('[data-kind="winback"]')).toContainText("1 win-back offer ready");
    await expect(preview).toContainText("haven't visited in 60+ days");
    await atSizes(page, [SIZES[1], SIZES[2]], async (w) => {
      await preview.scrollIntoViewIfNeeded();
      await shoot(`home-preview-${String(w)}`, { fullPage: false });
    });
    await preview.getByRole("link", { name: "Review: 2 birthdays this week" }).click();
    await expect(page).toHaveURL(/\/dashboard\/suggestions#birthdays$/);
    await expect(page.getByRole("heading", { level: 1, name: "Suggestions" })).toBeVisible();
    await hydrated(page);
    const card = (name: string) => page.getByTestId("suggestion").filter({ hasText: name });
    await expect(page.getByTestId("suggestions-birthday").getByTestId("suggestion")).toHaveCount(2);
    await expect(page.getByTestId("suggestions-winback").getByTestId("suggestion")).toHaveCount(1);
    // Birthdays soonest first.
    await expect(
      page.getByTestId("suggestions-birthday").getByTestId("suggestion").first(),
    ).toContainText(names.amira);
    await expect(card(names.ben)).toContainText("Last visit");
    await atSizes(page, SIZES, (w) => shoot(`inbox-${String(w)}`));
    await page.setViewportSize({ width: 1440, height: 900 });

    const toasts = page.getByRole("region", { name: "Notifications" });
    const recent = (name: string) =>
      page.getByTestId("suggestion-recent").filter({ hasText: name });

    // Edit and send.
    await card(names.amira).getByTestId("suggestion-edit").click();
    const form = page.getByTestId("suggestion-edit-form");
    await expect(form).toBeVisible();
    await form.getByTestId("suggestion-draft-title").fill("");
    await form.getByTestId("suggestion-edit-send").click();
    await expect(form).toContainText("Add a title.", { timeout: SERVER_MS });
    await form.getByTestId("suggestion-draft-title").fill(`Birthday cake on us ${tag}`);
    await form.getByTestId("suggestion-edit-send").click();
    await expect(toasts.getByText("Sent.", { exact: true })).toBeVisible({ timeout: SERVER_MS });
    await expect(form).toHaveCount(0);
    await expect(card(names.amira)).toHaveCount(0, { timeout: SERVER_MS });
    await expect(recent(names.amira)).toHaveAttribute("data-status", "sent");

    // Skip.
    await card(names.ben).getByTestId("suggestion-skip").click();
    await expect(recent(names.ben)).toHaveAttribute("data-status", "skipped", {
      timeout: SERVER_MS,
    });
    await expect(card(names.ben)).toHaveCount(0);

    // Cara mutes the shop after her draft was made: Send re-checks and says plainly it wasn't sent.
    await post(page, "mute-member", { shopId, userId: cara.userId });
    await card(names.cara).getByTestId("suggestion-send").click();
    await expect(
      toasts.getByText("Not sent: this member no longer accepts offers from you."),
    ).toBeVisible({ timeout: SERVER_MS });
    await expect(recent(names.cara)).toHaveAttribute("data-status", "not_sent", {
      timeout: SERVER_MS,
    });
    await expect(recent(names.cara)).toContainText("Not sent");
    await expect(recent(names.cara)).toContainText(
      "This member no longer accepts offers from you.",
    );
    await expect(page.getByTestId("suggestion")).toHaveCount(0);

    // A re-run adds nothing back (skipped and decided drafts stay decided for their cycle).
    expect(await post(page, "suggestion-jobs", { shopId })).toEqual({ birthday: 0, winback: 0 });
    await page.reload();
    await expect(page.getByTestId("suggestion")).toHaveCount(0);
    await expect(page.getByTestId("suggestion-recent")).toHaveCount(3);
    await atSizes(page, [SIZES[1], SIZES[2]], (w) => shoot(`inbox-decided-${String(w)}`));

    // The owner's threshold: the win-back section names it after a save.
    const settings = page.getByTestId("suggestion-settings");
    await settings.getByRole("radio", { name: "30 days" }).click();
    await settings.getByTestId("suggestion-settings-save").click();
    await expect(toasts.getByText("Saved.", { exact: true })).toBeVisible({ timeout: SERVER_MS });
    await expect(page.getByTestId("suggestions-winback")).toContainText(
      "haven't visited for 30 days or more",
      { timeout: SERVER_MS },
    );

    // Delivery: only Amira's offer goes out.
    expect(await post(page, "private-offer-jobs", { shopId })).toEqual({ sent: 1 });
    const held = async (userId: string) =>
      (await post<{ count: number }>(page, "private-offers-held", { shopId, userId })).count;
    expect(await held(amira.userId)).toBe(1);
    expect(await held(ben.userId)).toBe(0);
    expect(await held(cara.userId)).toBe(0);
    expect(await held(dev.userId)).toBe(0);

    await amira.page.goto("/offers/saved");
    await hydrated(amira.page);
    await expect(
      amira.page.getByTestId("private-offer").filter({ hasText: `Birthday cake on us ${tag}` }),
    ).toBeVisible();
    await cara.page.goto("/offers/saved");
    await expect(cara.page.getByRole("heading", { level: 1, name: "Saved offers" })).toBeVisible();
    await hydrated(cara.page);
    await expect(cara.page.getByTestId("private-offer")).toHaveCount(0);
  } finally {
    await amira.context.close();
    await cara.context.close();
  }
});
