import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/**
 * P4-04 step E (plan §4.3, §5) on the production build: the customer's side of moderation. A buyer reports a listing
 * (reason required, details, the security check) and gets the acknowledgement with the review timeframe on screen and
 * in the inbox; a repeat gets the same answer. A seller whose listing a moderator removed sees the reason on My
 * listings and appeals once from the appeal page; a suspended seller sees the notice in place of the sell form. The
 * moderator's side (step F): journey 9 end to end below (queue, item, removal, appeal by another moderator). The E2E
 * server runs with the Market on.
 */

type Seeded = { sellerUserId: string; sellerCode: string; ids: string[] };

const unique = (): string => Math.random().toString(36).slice(2, 8);

async function seedListing(
  page: Page,
  data: { sellerName: string; sellerUserId?: string; title: string },
): Promise<Seeded> {
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: data.sellerName,
      ...(data.sellerUserId ? { sellerUserId: data.sellerUserId } : {}),
      listings: [{ title: data.title, pricePence: 2_500, category: "home" }],
    },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as Seeded;
}

async function moderate(
  page: Page,
  data: { listingId: string; action: "remove" | "warn" | "suspend"; reason: string },
): Promise<{ actionId: string }> {
  const res = await page.request.post("/api/test/moderation-decide", {
    data,
    headers: testApiHeaders(),
  });
  expect(res.status(), "moderation-decide").toBe(200);
  return (await res.json()) as { actionId: string };
}

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/** KI-206: park the pointer off the customer rail (it opens on hover at 1440 and covers the left column). */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

const SIZES = [
  [320, 640],
  [390, 844],
  [1440, 900],
] as const;

async function shootAll(
  page: Page,
  shoot: (n: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  opts: { fullPage?: boolean } = {},
): Promise<void> {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await parkPointer(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`, opts);
  }
}

test("[P4-04] report a listing: a reason is required; sent, the sheet acknowledges with 48 hours and the inbox has it; a repeat gets the same", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const tag = unique();
  const { ids } = await seedListing(page, { sellerName: "Omar Farouk", title: `Kettle ${tag}` });
  const listingId = ids[0] ?? "";
  await signInAs("customer");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/market/${listingId}`);
  await hydrated(page);

  await page.getByTestId("market-report").click();
  const sheet = page.getByRole("dialog", { name: "Report this listing" });
  await expect(sheet.getByTestId("report-form")).toBeVisible();
  // Every reason a listing offers, and nothing from another target's list.
  const chips = sheet.getByRole("group", { name: "What's the problem?" }).getByRole("button");
  await expect(chips).toHaveText([
    "Prohibited item",
    "Scam or fraud",
    "Misleading",
    "Offensive",
    "Contact details in the text",
    "Something else",
  ]);
  // No reason: refused on the sheet, nothing sent.
  await sheet.getByTestId("report-send").click();
  await expect(sheet.getByTestId("report-reason-error")).toHaveText("Choose a reason.");
  await shootAll(page, shoot, "report-sheet-error", { fullPage: false });

  await page.setViewportSize({ width: 390, height: 844 });
  await sheet.getByRole("button", { name: "Scam or fraud" }).click();
  await expect(sheet.getByRole("button", { name: "Scam or fraud" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(sheet.getByTestId("report-reason-error")).toHaveCount(0);
  const details = sheet.getByLabel("More details (optional)");
  await details.fill("Asks for payment by bank transfer before viewing.");
  await expect(sheet.getByText("49/500")).toBeVisible();
  await shootAll(page, shoot, "report-sheet", { fullPage: false });

  await page.setViewportSize({ width: 390, height: 844 });
  await sheet.getByTestId("report-send").click();
  const done = page.getByRole("dialog", { name: "Thanks for reporting" });
  await expect(done.getByTestId("report-ack")).toContainText(
    "Thanks. We'll review this within 48 hours and let you know the outcome.",
  );
  await shootAll(page, shoot, "report-ack", { fullPage: false });
  await done.getByTestId("report-done").click();
  await expect(done).toBeHidden();

  // The inbox has the same acknowledgement, at once.
  await page.goto("/notifications");
  const row = page.getByTestId("inbox-row").filter({ hasText: "Report received" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("within 48 hours");

  // A repeat: the same acknowledgement, and no second inbox row.
  await page.goto(`/market/${listingId}`);
  await hydrated(page);
  await page.getByTestId("market-report").click();
  await sheet.getByRole("button", { name: "Misleading" }).click();
  await sheet.getByTestId("report-send").click();
  await expect(done.getByTestId("report-ack")).toContainText("within 48 hours");
  await page.goto("/notifications");
  await expect(page.getByTestId("inbox-row").filter({ hasText: "Report received" })).toHaveCount(1);
});

test("[P4-04] a removed listing: My listings shows the reason; the seller appeals once; the decision page then shows the appeal", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const tag = unique();
  const me = await signInAs("customer");
  const { ids } = await seedListing(page, {
    sellerName: "Test customer",
    sellerUserId: me.userId,
    title: `Vape kit ${tag}`,
  });
  const listingId = ids[0] ?? "";
  const reason = "Vapes and e-cigarettes can't be sold on the Marketplace.";
  const { actionId } = await moderate(page, { listingId, action: "remove", reason });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/market/mine");
  await hydrated(page);
  const card = page.getByTestId("my-listing").filter({ hasText: `Vape kit ${tag}` });
  await expect(card.getByTestId("my-listing-state")).toHaveText("Removed");
  await expect(card.getByTestId("my-listing-removal")).toContainText(`Reason: ${reason}`);
  const appeal = card.getByTestId("my-listing-appeal");
  await expect(appeal).toHaveText(/^See why and appeal by \d{1,2} [A-Z][a-z]{2} \d{4}$/);
  await card.scrollIntoViewIfNeeded();
  await shootAll(page, shoot, "mine-removed");

  await page.setViewportSize({ width: 390, height: 844 });
  await appeal.click();
  await expect(page).toHaveURL(`/market/appeals/${actionId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Listing removed" })).toBeVisible();
  await expect(page.getByTestId("appeal-decision")).toContainText(`Vape kit ${tag}`);
  await expect(page.getByTestId("appeal-reason")).toHaveText(reason);
  await hydrated(page);
  // Empty: refused on the page.
  await page.getByTestId("appeal-send").click();
  await expect(page.getByText("Tell us why the decision should change.")).toBeVisible();
  await shootAll(page, shoot, "appeal-form");

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByLabel("Your appeal")
    .fill("It's a vapour barrier membrane for a bathroom, not a vape. The photo shows the roll.");
  await page.getByTestId("appeal-send").click();
  await expect(page.getByTestId("appeal-state")).toContainText(
    "Your appeal is with a moderator who wasn't part of the first decision.",
  );
  await expect(page.getByTestId("appeal-form")).toHaveCount(0);
  // From the server too: the page read again shows the open appeal, never the form.
  await page.reload();
  await expect(page.getByTestId("appeal-state")).toContainText("Your appeal is with a moderator");
  await shootAll(page, shoot, "appeal-sent");

  // My listings shows the appeal is in.
  await page.goto("/market/mine");
  await expect(card.getByTestId("my-listing-appeal")).toHaveText("Appeal sent");

  // Someone else's decision (or an unknown id): the not-found page, nothing about it.
  await page.goto("/market/appeals/0199d3e0-0000-7000-8000-00000000dead");
  await expect(
    page.getByRole("heading", { level: 1, name: "We can't find that page" }),
  ).toBeVisible();
});

test("[P4-04] a suspended seller: the Sell page and My listings show the suspension with its appeal; no edit or renew", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const tag = unique();
  const me = await signInAs("customer");
  await page.request.post("/api/test/market-adult", {
    data: { userId: me.userId },
    headers: testApiHeaders(),
  });
  const { ids } = await seedListing(page, {
    sellerName: "Test customer",
    sellerUserId: me.userId,
    title: `Lamp ${tag}`,
  });
  const { actionId } = await moderate(page, {
    listingId: ids[0] ?? "",
    action: "suspend",
    reason: "Several listings for counterfeit goods.",
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/market/sell");
  const notice = page.getByTestId("sell-suspended");
  await expect(notice).toContainText("You're suspended from the Marketplace");
  await expect(page.getByTestId("sell-form")).toHaveCount(0);
  await expect(notice.getByRole("link", { name: "See why and appeal" })).toHaveAttribute(
    "href",
    `/market/appeals/${actionId}`,
  );
  await shootAll(page, shoot, "sell-suspended");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/market/mine");
  await hydrated(page);
  await expect(page.getByTestId("sell-suspended")).toBeVisible();
  await expect(page.getByTestId("mine-sell")).toHaveCount(0);
  const card = page.getByTestId("my-listing").filter({ hasText: `Lamp ${tag}` });
  await expect(card).toBeVisible();
  await expect(card.getByTestId("my-listing-edit")).toHaveCount(0);
  await expect(card.getByTestId("my-listing-renew")).toHaveCount(0);
  // Hide/show of the number and mark sold stay (C-218).
  await expect(card.getByTestId("my-listing-phone")).toBeVisible();
  await expect(card.getByTestId("my-listing-sold")).toBeVisible();
  await shootAll(page, shoot, "mine-suspended");

  await page.goto(`/market/appeals/${actionId}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Marketplace suspension" }),
  ).toBeVisible();
  await expect(page.getByTestId("appeal-form")).toBeVisible();
});

// ── step F: journey 9 end to end (plan §4.2, §10) ────────────────────────────────────────────────────────────────────

/** A second person, signed in on their own phone-sized browser. */
async function person(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page; userId: string }> {
  const context = await newClientContext(browser, baseURL, {
    viewport: { width: 390, height: 844 },
  });
  const res = await context.request.post("/api/test/session", {
    data: { role: "customer", profile: true },
    headers: testApiHeaders(),
  });
  expect(res.status(), "test session").toBe(200);
  const { userId } = (await res.json()) as { userId: string };
  return { context, page: await context.newPage(), userId };
}

/** The image job for the seller's submitted listing photos (E2E runs no worker). */
async function processListingPhotos(page: Page, ownerUserId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const res = await page.request.post("/api/test/process-uploads", {
          data: { ownerUserId },
          headers: testApiHeaders(),
        });
        expect(res.ok(), "process uploads").toBe(true);
        return ((await res.json()) as { results: unknown[] }).results.length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
}

/** The worker's moderation notices for one seller's decisions (E2E runs no worker). */
async function runNotices(page: Page, sellerUserId: string): Promise<void> {
  const res = await page.request.post("/api/test/moderation-notice-jobs", {
    data: { sellerUserId },
    headers: testApiHeaders(),
  });
  expect(res.ok(), "moderation notices").toBe(true);
}

/** Admin pages at 320 and 1440 (CLAUDE.md "Screenshots"), no sideways scroll at either. */
async function shootAdmin(
  page: Page,
  shoot: (n: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
): Promise<void> {
  for (const [w, h] of [SIZES[0], SIZES[2]]) {
    await page.setViewportSize({ width: w, height: h });
    await parkPointer(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`);
  }
}

/** A moderator opens a listing's queue item by its link (the item a hold or a report already opened is reused). */
async function openByLink(page: Page, listingId: string): Promise<void> {
  await page.goto("/admin/moderation");
  await hydrated(page);
  await page.getByTestId("open-by-link-ref").fill(`/market/${listingId}`);
  await page.getByTestId("open-by-link-go").click();
  await expect(page).toHaveURL(/\/admin\/moderation\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("moderation-item")).toBeVisible();
  await hydrated(page);
}

test("[J9] [P4-04] a prohibited keyword is held; a report is acknowledged; a moderator removes; the seller appeals and another moderator grants it", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(240_000);
  const tag = unique();
  const seller = await person(browser, baseURL ?? "");
  const buyer = await person(browser, baseURL ?? "");
  try {
    // 1. The seller lists "v4pe" with a photo: held, "Under review" (the matched term is never shown to them).
    const s = seller.page;
    await s.request.post("/api/test/market-adult", {
      data: { userId: seller.userId },
      headers: testApiHeaders(),
    });
    await s.goto("/market/sell");
    await hydrated(s);
    await expect(s.locator("[data-sell-form]")).not.toHaveAttribute("data-hydrating", {
      timeout: 15_000,
    });
    await s.getByTestId("sell-photo-input").setInputFiles(`${__dirname}/fixtures/shop-cover.jpg`);
    await processListingPhotos(s, seller.userId);
    await expect(s.getByTestId("sell-photo")).toHaveCount(1, { timeout: 15_000 });
    const heldTitle = `Mint v4pe starter kit ${tag}`;
    await s.getByTestId("sell-title").fill(heldTitle);
    await s.getByTestId("sell-description").fill("Hardly used, with charger.");
    await s.getByTestId("sell-price").fill("15");
    await s.getByTestId("sell-category").selectOption("home");
    await s.getByTestId("sell-phone").fill("07911 123456");
    await s.getByTestId("sell-area").fill("Camden, NW1");
    await s.getByRole("checkbox", { name: "I agree to the Marketplace Rules" }).check();
    await s.getByTestId("sell-submit").click();
    await expect(s).toHaveURL(/\/market\/mine$/);
    const held = s.getByTestId("my-listing").filter({ hasText: heldTitle });
    await expect(held.getByTestId("my-listing-state")).toHaveText("Under review");
    await expect(held).not.toContainText("vape");
    const heldId = (await held.getAttribute("data-listing-id")) ?? "";

    // 2. A live listing of the same seller; a buyer reports it and is acknowledged at once.
    const { ids } = await seedListing(page, {
      sellerName: "Test customer",
      sellerUserId: seller.userId,
      title: `Designer handbag ${tag}`,
    });
    const reportedId = ids[0] ?? "";
    const b = buyer.page;
    await b.goto(`/market/${reportedId}`);
    await hydrated(b);
    await b.getByTestId("market-report").click();
    const sheet = b.getByRole("dialog", { name: "Report this listing" });
    await sheet.getByRole("button", { name: "Scam or fraud" }).click();
    await sheet.getByLabel("More details (optional)").fill("Counterfeit: the logo is wrong.");
    await sheet.getByTestId("report-send").click();
    await expect(
      b.getByRole("dialog", { name: "Thanks for reporting" }).getByTestId("report-ack"),
    ).toContainText("within 48 hours");

    // 3. A moderator: the queue, then the held listing by link: the matched term and the private photo.
    await signInAs("admin_moderator");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/admin/moderation?kind=listing");
    await hydrated(page);
    await expect(page.getByRole("heading", { level: 1, name: "Moderation" })).toBeVisible();
    await expect(page.getByTestId("queue-item").first()).toBeVisible();
    await shootAdmin(page, shoot, "moderation-queue");

    await page.setViewportSize({ width: 1440, height: 900 });
    await openByLink(page, heldId);
    await expect(page.getByRole("heading", { level: 1, name: heldTitle })).toBeVisible();
    await expect(page.getByTestId("item-terms")).toContainText("vape");
    const photo = page.getByTestId("item-photo");
    await expect(photo).toHaveCount(1);
    await expect
      .poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    await page.getByTestId("decide-remove").click();
    await page.getByTestId("decide-reason-reason").fill("Vapes can't be sold on the Marketplace.");
    await page.getByTestId("decide-reason-confirm").click();
    await expect(page.getByTestId("item-decided")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("item-action")).toContainText("Removed");

    // 4. The reported listing: the report with the reporter's first name and member ID. A second tab opened before
    // the decision gets "Already decided".
    await openByLink(page, reportedId);
    const itemUrl = page.url();
    await expect(page.getByTestId("item-report")).toContainText("Scam or fraud");
    await expect(page.getByTestId("item-reporter")).toHaveText(/^\S+ · [2-9A-HJKMNP-TV-Z]{6}$/);
    await expect(page.getByTestId("item-strikes")).toHaveText("1 of 3 active");
    await expect(page.getByTestId("decide-remove")).toBeVisible();
    await shootAdmin(page, shoot, "moderation-item");
    const stale = await page.context().newPage();
    await stale.goto(itemUrl);
    await hydrated(stale);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("decide-remove").click();
    const reason = "Counterfeit designer goods.";
    await page.getByTestId("decide-reason-reason").fill(reason);
    await page.getByTestId("decide-reason-confirm").click();
    await expect(page.getByTestId("item-decided")).toBeVisible({ timeout: 15_000 });
    await stale.getByTestId("decide-dismiss").click();
    await expect(stale.getByTestId("decision-error")).toHaveText(
      "Already decided: another moderator got there first.",
    );
    await stale.close();

    // 5. The notices: the seller is told the reason and can appeal; the reporter is told the outcome.
    await runNotices(page, seller.userId);
    await b.goto("/notifications");
    await expect(b.getByTestId("inbox-row").filter({ hasText: "Report reviewed" })).toContainText(
      "we took it down",
    );
    await s.goto("/notifications");
    const notice = s.getByTestId("inbox-row").filter({ hasText: "Listing removed" });
    await expect(notice).toHaveCount(2);
    await s.goto("/market/mine");
    await hydrated(s);
    const bag = s.getByTestId("my-listing").filter({ hasText: `Designer handbag ${tag}` });
    await expect(bag.getByTestId("my-listing-removal")).toContainText(`Reason: ${reason}`);
    // The seller never sees who reported.
    await expect(bag).not.toContainText("Test ·");
    await bag.getByTestId("my-listing-appeal").click();
    await expect(s).toHaveURL(/\/market\/appeals\//);
    await hydrated(s);
    await s.getByLabel("Your appeal").fill("It's genuine: I have the receipt from the shop.");
    await s.getByTestId("appeal-send").click();
    await expect(s.getByTestId("appeal-state")).toContainText("Your appeal is with a moderator");

    // 6. The first moderator sees it as their own decision; a different moderator grants it.
    await page.goto("/admin/moderation?tab=appeals");
    await hydrated(page);
    const mine = page.getByTestId("appeal-item").filter({ hasText: `Designer handbag ${tag}` });
    await expect(mine.getByTestId("appeal-mine")).toBeVisible();
    await signInAs("admin_moderator");
    await page.goto("/admin/moderation?tab=appeals");
    await hydrated(page);
    const appeal = page.getByTestId("appeal-item").filter({ hasText: `Designer handbag ${tag}` });
    await expect(appeal.getByTestId("appeal-text")).toHaveText(
      "It's genuine: I have the receipt from the shop.",
    );
    await expect(appeal.getByTestId("appeal-mine")).toHaveCount(0);
    // Visible, not only in the DOM: a streamed segment sits hidden until React reveals it.
    await expect(appeal.getByTestId("appeal-grant")).toBeVisible();
    await shootAdmin(page, shoot, "moderation-appeals");
    await page.setViewportSize({ width: 1440, height: 900 });
    await appeal.getByTestId("appeal-grant").click();
    await expect(appeal).toHaveCount(0, { timeout: 15_000 });

    // 7. Granted: the strike is gone and the listing is live again; the seller is told.
    await runNotices(page, seller.userId);
    await s.goto("/market/mine");
    await expect(bag.getByTestId("my-listing-state")).toHaveText("Live");
    await s.goto("/notifications");
    await expect(s.getByTestId("inbox-row").filter({ hasText: "Appeal decided" })).toHaveCount(1);
  } finally {
    await seller.context.close();
    await buyer.context.close();
  }
});
