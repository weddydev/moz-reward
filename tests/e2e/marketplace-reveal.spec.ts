import path from "node:path";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P4-03 step F (journey 9's contact half; plan `docs/phases/P4-03-plan.md` §7, §9 MUST 2, 5, 7, 8) on the production
 * build: a visitor is asked to sign in; a customer confirms 18+ in the age sheet, then the number shows (a `tel:`
 * link and Copy) and never reaches the page's HTML or RSC payload or a Sentry click breadcrumb; a hidden number; the
 * security check from the 6th reveal of the day; the 21st reveal of the day is refused; an under-18 answer blocks
 * selling and revealing while browsing stays open, and support clears it. The limits, races, London midnight, Redis
 * down and every refusal are the integration suite's (tests/integration/listing-reveal.test.ts, age-confirm.test.ts).
 */

// The Sentry check throws one probe error on purpose (as sentry-browser.spec.ts does).
test.use({ guardAllow: [/^pageerror: sentry-probe/] });

const PHONE = "+447700900123";
/** Every way the number may be written: E.164, national, national spaced, international spaced. */
const FORMS = ["+447700900123", "07700900123", "07700 900123", "+44 7700 900123", "7700900123"];

type Seeded = { sellerUserId: string; sellerCode: string; ids: string[] };

const unique = (): string => Math.random().toString(36).slice(2, 8);

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

/** KI-206: park the pointer off the customer rail so it doesn't open over the page at 1440. */
async function parkPointer(page: Page): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  await page.mouse.move(width - 1, 1);
}

async function shootAt(
  page: Page,
  shoot: (n: string) => Promise<string>,
  name: string,
  sizes: readonly (readonly [number, number])[] = [
    [320, 640],
    [390, 844],
    [1440, 900],
  ],
): Promise<void> {
  const start = page.viewportSize();
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    await parkPointer(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await shoot(`${name}-${String(w)}`);
  }
  if (start) await page.setViewportSize(start);
  await parkPointer(page);
}

async function seed(
  page: Page,
  listings: { title: string; phone?: string; phoneHidden?: boolean }[],
): Promise<Seeded> {
  const res = await page.request.post("/api/test/market-listings", {
    data: {
      sellerName: "Sam Seller",
      listings: listings.map((l) => ({ pricePence: 12_000, category: "sports", ...l })),
    },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as Seeded;
}

async function presetReveals(page: Page, userId: string, count: number): Promise<void> {
  const res = await page.request.post("/api/test/market-reveals-preset", {
    data: { userId, count },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
}

/** The page's HTML and its RSC payload, as this buyer's browser would fetch them: neither holds the number. */
async function expectNoNumberInPage(page: Page, id: string): Promise<void> {
  for (const headers of [{}, { RSC: "1" }]) {
    const res = await page.request.get(`/market/${id}`, { headers });
    expect(res.status()).toBe(200);
    const body = await res.text();
    for (const form of FORMS)
      expect(body, `${form} in ${JSON.stringify(headers)}`).not.toContain(form);
  }
}

/** The age sheet: month and year (both start empty), the neutral double-check, then the answer. */
async function answerAge(page: Page, born: { month: number; year: number }): Promise<void> {
  const form = page.getByTestId("age-form");
  await expect(form.getByTestId("age-month")).toHaveValue("");
  await expect(form.getByTestId("age-year")).toHaveValue("");
  await expect(form.getByTestId("age-kept")).toContainText("We don't store your date of birth");
  await form.getByTestId("age-month").selectOption(String(born.month));
  await form.getByTestId("age-year").selectOption(String(born.year));
  await form.getByTestId("age-submit").click();
  await expect(form.getByTestId("age-double-check")).toHaveText(/^\w+ \d{4}, is that right\?$/);
  await form.getByTestId("age-submit").click();
}

const thisYear = (): number =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format());

test("[J9] [P4-03] an adult buyer reveals a seller's number: age sheet first, then a tel: link the page and Sentry never hold", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(150_000);
  const tag = unique();
  const seller = await seed(page, [
    { title: `Road bike ${tag}`, phone: PHONE },
    { title: `Hidden bike ${tag}`, phone: PHONE, phoneHidden: true },
    { title: `Check bike ${tag}`, phone: PHONE },
    { title: `Limit bike ${tag}`, phone: PHONE },
  ]);
  const [open = "", hidden = "", check = "", limitId = ""] = seller.ids;

  // A visitor is asked to sign in, and comes back to this listing.
  await page.goto(`/market/${open}`);
  const signIn = page.getByTestId("reveal-sign-in");
  await expect(signIn).toHaveAttribute(
    "href",
    `/sign-in?returnTo=${encodeURIComponent(`/market/${open}`)}`,
  );

  const me = await signInAs("customer");
  await page.goto(`/market/${open}`);
  await hydrated(page);
  await expectNoNumberInPage(page, open);

  // Not yet 18+: the tap opens the age sheet; once confirmed, the reveal runs.
  await page.getByTestId("reveal-button").click();
  await expect(page.getByRole("dialog", { name: "Confirm you're 18 or over" })).toBeVisible();
  await shootAt(page, shoot, "reveal-age-sheet");
  await answerAge(page, { month: 6, year: thisYear() - 30 });
  const call = page.getByTestId("reveal-call");
  await expect(call).toHaveText("Call 07700 900123");
  await expect(call).toHaveAttribute("href", `tel:${PHONE}`);
  for (const attr of ["aria-label", "title", "name"]) {
    await expect(call).not.toHaveAttribute(attr);
    await expect(page.getByTestId("reveal-copy")).not.toHaveAttribute(attr);
  }
  await shootAt(page, shoot, "reveal-shown");

  // §9 SHOULD 4: analytics (Umami, after consent) sends page views (URL, title, referrer) and `data-umami-event`
  // clicks only; after a reveal none of them carries the number.
  expect(await page.getByTestId("reveal-card").locator("[data-umami-event]").count()).toBe(0);
  for (const form of FORMS) {
    expect(page.url()).not.toContain(form.replace(/\s/g, ""));
    expect(await page.title()).not.toContain(form);
  }

  // §9 MUST 2: clicks on the link and Copy leave no number in what the browser SDK sends.
  await page.waitForFunction(() => "__SENTRY__" in window, undefined, { timeout: 10_000 });
  await page.evaluate(() => {
    document.addEventListener("click", (e) => {
      if ((e.target as Element | null)?.closest('a[href^="tel:"]')) e.preventDefault();
    });
  });
  await call.click();
  await page.getByTestId("reveal-copy").click();
  await expect(page.getByTestId("reveal-copied")).toBeVisible();
  const tunnel = page.waitForRequest(
    (r) => r.url().endsWith("/api/monitoring") && r.method() === "POST",
  );
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error("sentry-probe after reveal");
    }, 0);
  });
  const envelope = (await tunnel).postData() ?? "";
  expect(envelope).toContain("ui.click");
  for (const form of FORMS) expect(envelope, form).not.toContain(form);

  // The number lives in the card's state only: not in the page after the reveal, gone on reload.
  await expectNoNumberInPage(page, open);
  await page.reload();
  await expect(page.getByTestId("reveal-button")).toBeVisible();
  await expect(page.getByTestId("reveal-call")).toHaveCount(0);

  // A hidden number says so, with no button.
  await page.goto(`/market/${hidden}`);
  await expect(page.getByTestId("reveal-hidden")).toHaveText("The seller has hidden their number.");
  await expect(page.getByTestId("reveal-button")).toHaveCount(0);
  await shootAt(page, shoot, "reveal-hidden");

  // From the 6th distinct listing of the day the security check runs first (local: the bypass token), then the reveal.
  await presetReveals(page, me.userId, 5);
  await page.goto(`/market/${check}`);
  await hydrated(page);
  await page.getByTestId("reveal-button").click();
  await expect(page.getByTestId("reveal-call")).toHaveText("Call 07700 900123");

  // The 21st distinct listing of the day is refused, until tomorrow.
  await presetReveals(page, me.userId, 20);
  await page.goto(`/market/${limitId}`);
  await hydrated(page);
  await page.getByTestId("reveal-button").click();
  await expect(page.getByTestId("reveal-limit")).toHaveText(
    "You can reveal 20 numbers a day. Please try again tomorrow.",
  );
  await expect(page.getByTestId("reveal-call")).toHaveCount(0);
  await shootAt(page, shoot, "reveal-limit");
});

test("[J9] [P4-03] an under-18 answer blocks selling and revealing, browsing stays open, and support can clear it", async ({
  page,
  signInAs,
  shoot,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const tag = unique();
  const seller = await seed(page, [{ title: `Kids bike ${tag}`, phone: PHONE }]);
  const listing = seller.ids[0] ?? "";
  const me = await signInAs("customer");

  // The sell page asks first, inline; January of 17 years ago is always under 18.
  await page.goto("/market/sell");
  await hydrated(page);
  await expect(page.getByTestId("sell-adult")).toContainText("18 or over");
  await expect(page.getByTestId("sell-form")).toHaveCount(0);
  await answerAge(page, { month: 1, year: thisYear() - 17 });
  await expect(page.getByTestId("age-under-18")).toHaveText(
    "Selling and contacting sellers on the Market are for people aged 18 or over. You can still browse listings.",
  );
  await expect(page.getByTestId("sell-form")).toHaveCount(0);
  await shootAt(page, shoot, "age-under-18");

  // The answer locks the question: still no form after a reload; the listing reads, the reveal doesn't.
  await page.reload();
  await expect(page.getByTestId("age-under-18")).toBeVisible();
  await expect(page.getByTestId("age-form")).toHaveCount(0);
  await page.goto(`/market/${listing}`);
  await expect(page.getByRole("heading", { level: 1, name: `Kids bike ${tag}` })).toBeVisible();
  await expect(page.getByTestId("reveal-age-refused")).toBeVisible();
  await expect(page.getByTestId("reveal-button")).toHaveCount(0);
  const refused = await page.request.post("/api/market/reveal", {
    data: { listingId: listing },
    headers: { "Content-Type": "application/json", Origin: baseURL ?? "" },
  });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).not.toContain("7700");
  await page.goto("/me");
  await expect(page.getByTestId("me-age")).toContainText("aged 18 or over");

  // Support sees the date of the answer (no birth data) and clears it; the customer is asked again.
  const context = await newClientContext(browser, baseURL ?? "");
  const res = await context.request.post("/api/test/session", {
    data: { role: "admin_support" },
    headers: testApiHeaders(),
  });
  expect(res.status()).toBe(200);
  const admin = await context.newPage();
  await admin.goto(`/admin/customers/${me.userId}`);
  await expect(admin.getByTestId("customer-age-refused")).toContainText("Answered under 18 on");
  // `shoot` follows the test's own page; the admin's page is another context, shot to the same folder.
  for (const [w, h] of [
    [320, 640],
    [1440, 900],
  ] as const) {
    await admin.setViewportSize({ width: w, height: h });
    await expect
      .poll(() => admin.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await admin.screenshot({
      path: path.join(
        ".artifacts",
        "screens",
        "J9",
        `admin-age-check-${String(w)}--${test.info().project.name}.png`,
      ),
      fullPage: true,
    });
  }
  await admin.getByTestId("customer-age-clear").click();
  await admin.getByTestId("customer-age-reason").selectOption("entered_wrong_date");
  await admin.getByTestId("customer-age-clear-confirm").click();
  await expect(admin.getByTestId("customer-age-none")).toHaveText("Not asked yet.");
  await context.close();

  await page.goto("/me");
  await hydrated(page);
  await page.getByTestId("me-age-open").click();
  await expect(page.getByTestId("age-form")).toBeVisible();
});
