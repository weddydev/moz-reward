import path from "node:path";
import { relay } from "./support/relay";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/**
 * P3-06 (journey 6) on the production build: a member claims an offer, the team confirms it at the counter, a second
 * claim is refused; saved, claimed and private offers; sending a private offer; removing a misleading one. Who may claim
 * what, when, is the integration suite's.
 */
test.use({ realtime: true });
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

type SeedOffer = { title: string; endsInSec?: number; privateFor?: string };

async function seedShop(page: Page, memberUserId: string) {
  const name = `Brew & Bloom ${unique()}`;
  const shop = await post<{ shopId: string; shopCode: string }>(page, "shop", {
    status: "active",
    name,
    details: true,
    programme: "sample",
    memberUserId,
  });
  const offers = async (list: SeedOffer[]) =>
    (await post<{ ids: string[] }>(page, "offers", { shopId: shop.shopId, offers: list })).ids;
  return { ...shop, name, offers };
}

/** The customer's phone, signed in. */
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

async function photos(page: Page): Promise<void> {
  await page.route("**/dev-cdn/public/shops/**", (route) =>
    route.fulfill({
      path: path.join(__dirname, "fixtures", "shop-cover.jpg"),
      contentType: "image/jpeg",
    }),
  );
}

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

test("[P3-06] [J6] a member claims an offer, the team confirms it, a second claim is refused", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await photos(page);
  const staff = await phone(browser, baseURL ?? "");
  try {
    const { userId } = await signInAs("customer", { profile: true });
    const shop = await seedShop(page, userId);
    const [offerId] = await shop.offers([{ title: `Free cookie ${unique()}` }]);
    const res = await staff.context.request.post("/api/test/session", {
      data: { role: "staff", shopId: shop.shopId },
      headers: testApiHeaders(),
    });
    expect(res.status()).toBe(200);

    await page.goto(`/offers/${offerId ?? ""}`);
    await hydrated(page);
    await page.getByTestId("claim-button").click();
    const card = page.getByTestId("claim-card");
    await expect(card).toBeVisible({ timeout: SERVER_MS });
    const label = (await card.getByRole("img").getAttribute("aria-label")) ?? "";
    const code = label.replace("Offer code", "").replace(/\s/g, "");
    expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{6}$/);
    const memberId = (await page.getByTestId("claim-member-id").textContent()) ?? "";
    expect(memberId).toMatch(/^[0-9A-Z]{3}-[0-9A-Z]{3}$/);
    await expect
      .poll(() =>
        card.evaluate((el) =>
          el.getAnimations({ subtree: true }).every((a) => a.playState !== "running"),
        ),
      )
      .toBe(true);
    await expect(card).toBeInViewport({ ratio: 1 });
    await atSizes(page, SIZES, async (w) => {
      await card.evaluate((el) => {
        el.scrollIntoView({ block: "center" });
      });
      await shoot(`claim-code-${String(w)}`, { fullPage: false });
    });

    const till = staff.page;
    await till.goto("/dashboard/requests");
    await hydrated(till);
    const box = till.getByTestId("redeem-confirm");
    await box.getByRole("radio", { name: "Offer" }).click();
    await till.getByTestId("redeem-confirm-member").fill(memberId.toLowerCase());
    await till.getByTestId("redeem-confirm-code").fill("222222");
    await till.getByTestId("redeem-confirm-submit").click();
    await expect(box).toContainText("Code not recognised", { timeout: SERVER_MS });
    await till.getByTestId("redeem-confirm-code").fill(code);
    const wide = till.viewportSize();
    await till.setViewportSize({ width: 320, height: 640 });
    await till.getByTestId("redeem-confirm-submit").click();
    const used = till.getByTestId("redeem-confirmed");
    await expect(used).toContainText("Offer used:", { timeout: SERVER_MS });
    // On a phone the answer must not sit behind the dock.
    await expect
      .poll(() =>
        used.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + 8, r.bottom - 4));
        }),
      )
      .toBe(true);
    if (wide) await till.setViewportSize(wide);
    const dir = path.join(".artifacts", "screens", "P3-06");
    await atSizes(till, [SIZES[0], SIZES[2]], (w) =>
      till.screenshot({
        path: path.join(dir, `staff-confirm-${String(w)}--${test.info().project.name}.png`),
        animations: "disabled",
      }),
    );

    await relay(page.request, shop.shopId);
    await expect(page.getByTestId("claim-used")).toBeVisible({ timeout: SERVER_MS });
    // Another tab: a reload here could cut short the refresh the confirm just triggered.
    const tab = await page.context().newPage();
    await tab.goto(`/offers/${offerId ?? ""}`);
    await expect(tab.getByTestId("claim-closed")).toHaveAttribute("data-step", "used");
    await expect(tab.getByTestId("claim-button")).toHaveCount(0);
  } finally {
    await staff.context.close();
  }
});

test("[P3-06] [J6] saved offers: private offers accepted or skipped, claims and saved ones; an ended offer is hidden", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  await photos(page);
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  const tag = unique();
  const [saved] = await shop.offers([
    { title: `Half-price cake ${tag}` },
    { title: `Over soon ${tag}`, endsInSec: 1 },
    { title: `Free coffee on us ${tag}`, privateFor: userId },
    { title: `A slice for you ${tag}`, privateFor: userId },
  ]);
  // Over, and private offers: never in the feed.
  await expect(async () => {
    await page.goto(`/offers?q=${tag}`);
    await expect(page.getByText(`Half-price cake ${tag}`)).toBeVisible();
    await expect(page.getByText(`Over soon ${tag}`)).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: SERVER_MS });
  await hydrated(page);
  await expect(page.getByText(`Free coffee on us ${tag}`)).toHaveCount(0);
  await page.goto(`/offers/${saved ?? ""}`);
  await hydrated(page);
  await page.getByTestId("offer-save").first().click();
  await expect(page.getByTestId("offer-save").first()).toHaveAttribute("aria-pressed", "true");
  // The page's back link: the side menu would stay open under the mouse and cover the next link.
  await page.getByRole("main").getByRole("link", { name: "Offers", exact: true }).click();
  await page.getByTestId("offers-saved-link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Saved offers" })).toBeVisible();
  await hydrated(page);
  await expect(page.getByTestId("saved").getByTestId("feed-offer")).toContainText(tag);

  const offer = (title: string) =>
    page.getByTestId("private-offer").filter({ hasText: `${title} ${tag}` });
  await offer("A slice for you").getByTestId("claim-skip").click();
  await expect(offer("A slice for you")).toHaveCount(0, { timeout: SERVER_MS });
  await offer("Free coffee on us").getByTestId("claim-button").click();
  await expect(page.getByTestId("claim-card")).toBeVisible({ timeout: SERVER_MS });
  await page.reload();
  await hydrated(page);
  const claim = page.getByTestId("claim").filter({ hasText: `Free coffee on us ${tag}` });
  await expect(claim).toHaveAttribute("data-state", "ready");
  await atSizes(page, SIZES, (w) => shoot(`saved-${String(w)}`));
  await claim.getByTestId("claim-button").click();
  await expect(claim.getByTestId("claim-card")).toBeVisible({ timeout: SERVER_MS });
});

test("[P3-06] a private offer's notification link opens it for its recipient only (fix-qa-1212 Owner 2)", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const { userId } = await signInAs("customer", { profile: true });
  const shop = await seedShop(page, userId);
  const tag = unique();
  const [id = ""] = await shop.offers([{ title: `Free coffee on us ${tag}`, privateFor: userId }]);
  // `private_offer` / `birthday_offer` / `winback_offer` push to /offers/{id}.
  await page.goto(`/offers/${id}`);
  await hydrated(page);
  const card = page.getByTestId("private-offer");
  await expect(
    card.getByRole("heading", { level: 1, name: `Free coffee on us ${tag}` }),
  ).toBeVisible();
  await expect(card.getByTestId("claim-button")).toHaveText("Accept");
  await expect(card.getByTestId("claim-skip")).toBeVisible();
  await atSizes(page, SIZES, (w) => shoot(`private-offer-page-${String(w)}`));
  await card.getByTestId("claim-button").click();
  await expect(card.getByTestId("claim-card")).toBeVisible({ timeout: SERVER_MS });
  await page.reload();
  await hydrated(page);
  await expect(page.getByTestId("private-offer").getByTestId("claim-button")).toHaveText(
    "Show code",
  );

  // Another customer: the same page as an unknown id.
  const other = await phone(browser, baseURL ?? "");
  try {
    await other.page.goto(`/offers/${id}`);
    await expect(
      other.page.getByRole("heading", { name: "This offer is no longer available" }),
    ).toBeVisible();
    await expect(other.page.getByTestId("private-offer")).toHaveCount(0);
  } finally {
    await other.context.close();
  }
});

test("[P3-06] C-201: the offers feed sends no claim script", async ({ page, signInAs }) => {
  await signInAs("customer", { profile: true });
  const html = await (await page.request.get("/offers")).text();
  const scripts = new Set([...html.matchAll(/\/_next\/static\/[^"'\\ ]+?\.js/g)].map((m) => m[0]));
  expect(scripts.size).toBeGreaterThan(3);
  for (const src of scripts)
    expect(await (await page.request.get(src)).text(), src).not.toContain("claim-skip");
});

test("[P3-06] a member says yes to the shop's offers; the owner's private offer reaches their inbox (demo fix)", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
  isMobile,
  browserName,
}) => {
  test.setTimeout(120_000);
  test.slow(isMobile, "1440 px shots on a phone (KI-233)");
  const member = await phone(browser, baseURL ?? "");
  try {
    const shop = await seedShop(page, member.userId);
    await member.page.goto(`/shops/${shop.shopId}`);
    await hydrated(member.page);
    await member.page.getByTestId("shop-offers-prompt-accept").click();
    await expect(member.page.getByTestId("shop-offers-prompt")).toHaveCount(0, {
      timeout: SERVER_MS,
    });

    await signInAs("owner", { shopId: shop.shopId });
    await page.goto("/dashboard/customers");
    await hydrated(page);
    await page.getByTestId("private-offer-open").click();
    const form = page.getByTestId("private-offer-form");
    await expect(form).toBeVisible({ timeout: SERVER_MS });
    // The Customers page chooses no group for the owner: no Send until they have.
    await expect(form.getByTestId("private-offer-segment")).toHaveValue("");
    await expect(form.getByTestId("private-offer-send")).toBeDisabled();
    await expect(form.getByTestId("private-offer-reach")).toContainText(
      "Members who said yes to your offers get it in their inbox now, at most 2 a week each.",
    );
    // Chromium only: past 1024 px the sheet becomes a modal and the form starts over, sometimes seconds late
    // (KI-104), after the group below was chosen. So the page is loaded again before the form is filled.
    const size = page.viewportSize();
    if (browserName === "chromium") {
      await atSizes(page, SIZES, (w) =>
        shoot(`private-offer-group-${String(w)}`, { fullPage: false }),
      );
      if (size) await page.setViewportSize(size); // KI-233
      await page.reload();
      await hydrated(page);
      await page.getByTestId("private-offer-open").click();
      await expect(form).toBeVisible({ timeout: SERVER_MS });
    }
    await form.getByTestId("private-offer-segment").selectOption({ label: "New this month" });
    await expect(form.getByTestId("private-offer-send")).toBeEnabled();
    const title = `A slice on us ${unique()}`;
    await form.getByTestId("private-offer-title").fill(title);
    await form.getByTestId("private-offer-description").fill("Any cake, any day this week.");
    await form.getByTestId("private-offer-send").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText("Sent. Members who said yes to your offers"),
    ).toBeVisible({ timeout: SERVER_MS });

    expect(await post(page, "private-offer-jobs", { shopId: shop.shopId })).toEqual({ sent: 1 });
    // On a phone the header's bell counts it on every page, not only the Wallet.
    await member.page.setViewportSize({ width: 390, height: 844 });
    await member.page.goto("/offers");
    await expect(member.page.getByTestId("header-bell-badge")).toHaveText("1", {
      timeout: SERVER_MS,
    });
    await expect(
      member.page.getByRole("banner").getByRole("link", { name: "Notifications, 1 new" }),
    ).toBeVisible();
    await member.page.screenshot({
      path: path.join(
        ".artifacts",
        "screens",
        "P3-06",
        `member-bell-390--${test.info().project.name}.png`,
      ),
      animations: "disabled",
    });
    await member.page.goto("/notifications");
    await expect(member.page.getByTestId("inbox-row").filter({ hasText: shop.name })).toHaveCount(
      1,
      { timeout: SERVER_MS },
    );
  } finally {
    await member.context.close();
  }
});

test("[P3-06] the owner sends a private offer from a member's profile; a moderator removes an offer", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const member = await phone(browser, baseURL ?? "");
  try {
    const shop = await seedShop(page, member.userId);
    const title = `Misleading deal ${unique()}`;
    const [offerId] = await shop.offers([{ title }]);
    await signInAs("owner", { shopId: shop.shopId });
    await page.goto("/dashboard/customers");
    await hydrated(page);
    await page.getByTestId("customer-row").first().click();
    await expect(page.getByTestId("customer-profile")).toBeVisible();
    await hydrated(page);
    await page.getByTestId("private-offer-open").click();
    const form = page.getByTestId("private-offer-form");
    await expect(form).toBeVisible({ timeout: SERVER_MS });
    await atSizes(page, [SIZES[0], SIZES[2]], (w) =>
      shoot(`private-offer-${String(w)}`, { fullPage: false }),
    );
    await form.getByTestId("private-offer-send").click();
    await expect(form).toContainText("Add a title.", { timeout: SERVER_MS });
    await form.getByTestId("private-offer-title").fill("Free coffee on us");
    await form.getByTestId("private-offer-description").fill("Any size, any day this week.");
    await form.getByTestId("private-offer-send").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText("Sent. Members who said yes to your offers"),
    ).toBeVisible({ timeout: SERVER_MS });
    await expect(form).toHaveCount(0);

    await signInAs("admin_moderator");
    await page.goto(`/admin/moderation?tab=offers&q=${shop.shopCode}`);
    await hydrated(page);
    const row = page.locator(`[data-offer-id="${offerId ?? ""}"]`);
    await atSizes(page, [SIZES[0], SIZES[2]], (w) => shoot(`moderation-${String(w)}`));
    await row.getByTestId("offer-remove").click();
    await page.getByTestId("offer-remove-reason").fill("The price shown isn't the price charged.");
    await page.getByTestId("offer-remove-confirm").click();
    await expect(row).toHaveCount(0, { timeout: SERVER_MS });
    await member.page.goto(`/offers/${offerId ?? ""}`);
    await expect(
      member.page.getByRole("heading", { name: "This offer is no longer available" }),
    ).toBeVisible();
  } finally {
    await member.context.close();
  }
});
