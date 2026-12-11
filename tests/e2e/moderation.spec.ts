import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-04 step E (plan §4.3, §5) on the production build: the customer's side of moderation. A buyer reports a listing
 * (reason required, details, the security check) and gets the acknowledgement with the review timeframe on screen and
 * in the inbox; a repeat gets the same answer. A seller whose listing a moderator removed sees the reason on My
 * listings and appeals once from the appeal page; a suspended seller sees the notice in place of the sell form. The
 * moderator's side (queue, item, appeals) and journey 9 end to end are step F's. The E2E server runs with the Market on.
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
