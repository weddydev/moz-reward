import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P3-13 on the production build: an admin (finance) books a Featured slot for a shop on `/admin/featured`, a visitor
 * then sees that shop's offer in the feed's Featured block labelled "Featured · Ad" and the label on the offer page, the
 * admin records the slot's payment, then cancels the slot and it leaves the feed. The rules (max 3 at any instant
 * under a lock, plan states, moves, DST, payment once, authz) are tests/integration/featured-slots.test.ts and
 * tests/authz/featured.authz.test.ts. Screenshots of the admin page at 320 and 1440 (.artifacts/screens/P3-13).
 */

const unique = (): string => Math.random().toString(36).slice(2, 8);
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/**
 * Happy-hour windows end at 23:59 at the latest (`lib/loyalty/happy-hour.ts`), so an "all day" one is off for the
 * day's last UK minute. In that minute, or within 15 s of it, this waits for midnight, when the next day's begins
 * (KI-504). The wait is added to the test's own time.
 */
async function pastLastMinute(): Promise<void> {
  const DAY_MS = 86_400_000;
  const [h = 0, m = 0, s = 0] = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    timeStyle: "medium",
  })
    .format()
    .split(":")
    .map(Number);
  const left = DAY_MS - ((h * 60 + m) * 60 + s) * 1000;
  if (left > 75_000) return;
  test.setTimeout(test.info().timeout + left + 2_000);
  await new Promise((done) => setTimeout(done, left + 1_000));
}

/** The paid label and the happy-hour badge inside `box`: both there, one line high, not cut off, on the screen. */
async function wholeBadges(box: Locator, page: Page): Promise<void> {
  await pastLastMinute();
  for (const text of ["Featured · Ad", "Happy hour now"]) {
    const badge = box.getByText(text, { exact: true });
    await expect(badge).toBeVisible();
    const m = await badge.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const holder = (el.closest("article") ?? document.documentElement).getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(el);
      return {
        lines: Math.round(
          words.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
        ),
        cut: el.scrollWidth > el.clientWidth || r.left < holder.left || r.right > holder.right,
      };
    });
    expect(m, text).toEqual({ lines: 1, cut: false });
  }
  await noHorizontalScroll(page);
}

/** The visitor's screen at 320 px (`shoot` takes the admin's page). */
const shoot320 = (page: Page, name: string): Promise<Buffer> =>
  page.screenshot({
    path: `.artifacts/screens/P3-13/featured-ad-${name}-320-${test.info().project.name}.png`,
  });

/** `HH:MM` two hours after a `HH:MM` (the spec books a 2-hour slot from this UK minute). */
const plusTwoHours = (date: string, time: string): { date: string; time: string } => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCMinutes(h * 60 + m + 120);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
};

test.describe("[P3-13] featured slots", () => {
  test("[P3-13] finance books a slot → the feed shows the shop labelled Featured; payment, then cancel", async ({
    page,
    browser,
    browserName,
    baseURL,
    signInAs,
    shoot,
  }) => {
    // Two contexts, four dialogs and two widths (KI-10).
    test.setTimeout(120_000);
    const tag = unique();
    const name = `Gilded Bean ${tag}`;
    const title = `Free flat white ${tag}`;
    const shop = await post<{ shopId: string; shopCode: string }>(page, "shop", {
      status: "active",
      name,
      details: true,
      programme: "sample",
      // Happy hour all day, every day: its badge sits beside the paid label (IC-4).
      happyHours: {
        paused: false,
        notify: false,
        windows: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
          day,
          start: "00:00",
          end: "23:59",
          percent: 200,
        })),
      },
    });
    const {
      ids: [offerId],
    } = await post<{ ids: string[] }>(page, "offers", {
      shopId: shop.shopId,
      offers: [{ title }],
    });

    await signInAs("admin_finance", { totp: true });
    await page.goto("/admin/featured");
    await expect(page.getByRole("heading", { level: 1, name: "Featured slots" })).toBeVisible();

    // Book from this UK minute for 2 hours (the defaults start now). Other specs seed featured slots into the same
    // database, so room is made first; a booking that still finds the hour full is retried once room is made again.
    const row = page.getByTestId("featured-row").filter({ hasText: shop.shopCode });
    await expect(async () => {
      await post(page, "featured-room", { hours: 3 });
      await page.getByTestId("featured-book").click();
      const dialog = page.getByRole("dialog", { name: "Book a Featured slot" });
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("featured-shop-code").fill(shop.shopCode);
      const startDate = await dialog.getByTestId("featured-start-date").inputValue();
      const startTime = await dialog.getByTestId("featured-start-time").inputValue();
      const end = plusTwoHours(startDate, startTime);
      await dialog.getByTestId("featured-end-date").fill(end.date);
      await dialog.getByTestId("featured-end-time").fill(end.time);
      await page.getByTestId("featured-save").click();
      const booked = toasts(page).getByText("Slot booked.");
      const full = dialog.getByTestId("featured-error");
      await expect(booked.or(full)).toBeVisible();
      if (await full.isVisible()) {
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        throw new Error(`booking refused: ${await full.innerText()}`);
      }
      await expect(row).toHaveCount(1);
    }).toPass({ timeout: 45_000 });
    await expect(row).toHaveAttribute("data-phase", "running");
    await expect(row).toContainText("Running");
    // The table says "Not recorded"; the phone card (below md) says "Payment not recorded".
    await expect(row.getByTestId("featured-payment")).toContainText(/not recorded/i);

    // A visitor (own context, no session): the Featured block has the shop's offer, labelled.
    const visitor = await newClientContext(browser, baseURL ?? "");
    const v = await visitor.newPage();
    await v.goto("/offers");
    const featured = v.getByTestId("offers-featured").getByTestId("feed-offer");
    const card = featured.filter({ hasText: title });
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute("data-featured", "");
    await expect(card).toContainText("Featured · Ad");
    expect(await featured.count()).toBeLessThanOrEqual(3);
    await v.goto(`/offers/${offerId ?? ""}`);
    await expect(v.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(v.getByTestId("offer-featured")).toHaveText("Featured · Ad");
    // [IC-4] At 320 px the label and the happy-hour badge are whole: one line each, inside the card and the screen.
    await v.setViewportSize({ width: 320, height: 720 });
    await wholeBadges(v.getByTestId("offer-featured").locator("xpath=.."), v);
    await shoot320(v, "offer");
    await v.goto("/offers");
    await expect(card).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await wholeBadges(card, v);
    await shoot320(v, "feed");

    // The payment, recorded by hand once.
    await row.getByTestId("featured-pay").click();
    const pay = page.getByRole("dialog", { name: `Record the payment for ${name}` });
    await expect(pay).toBeVisible();
    await pay.getByTestId("featured-pay-amount").fill("not money");
    await page.getByTestId("featured-pay-save").click();
    await expect(pay).toContainText("Enter the amount paid in pounds, like 120.00.");
    await pay.getByTestId("featured-pay-amount").fill("120.00");
    await pay.getByTestId("featured-pay-reference").fill(`FS-${tag}`);
    await page.getByTestId("featured-pay-save").click();
    await expect(toasts(page)).toContainText(`Payment recorded for ${name}'s slot.`);
    await expect(row.getByTestId("featured-payment")).toContainText(`£120.00 · Bank transfer · `);
    await expect(row.getByTestId("featured-pay")).toHaveCount(0);

    // Screenshots of the page with the booked, paid slot (inspected), once the toasts have gone.
    await expect(toasts(page).getByText(/Slot booked|Payment recorded/)).toHaveCount(0, {
      timeout: 15_000,
    });
    for (const [w, h] of [
      [320, 720],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await expect(row).toBeVisible();
      await noHorizontalScroll(page);
      await shoot(`admin-featured-${String(w)}`);
    }
    const book = page.getByRole("dialog", { name: "Book a Featured slot" });
    await page.getByTestId("featured-book").click();
    await expect(book).toBeVisible();
    await shoot("admin-featured-book-1440", { fullPage: false });
    await page.keyboard.press("Escape");
    await expect(book).toBeHidden();
    // The dialogs follow DESIGN §6 like every admin dialog (P3-C close): a modal from lg, a bottom sheet below. After
    // a live resize only Chromium reliably switches the media query in time (KI-104); WebKit's phone sizes load there.
    if (browserName === "chromium") {
      await page.getByTestId("featured-book").click();
      await expect(book).toHaveAttribute("data-kind", "modal");
      await page.keyboard.press("Escape");
      await expect(book).toBeHidden();
      await page.setViewportSize({ width: 320, height: 720 });
      await page.getByTestId("featured-book").click();
      await expect(book).toHaveAttribute("data-kind", "sheet");
      await expect(book).toBeVisible();
      await shoot("admin-featured-book-320", { fullPage: false });
      await page.keyboard.press("Escape");
      await expect(book).toBeHidden();
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    // Cancel: the slot stays listed as cancelled (with its payment) and the shop leaves the Featured block.
    await row.getByTestId("featured-cancel").click();
    await page.getByTestId("featured-cancel-confirm").click();
    await expect(toasts(page)).toContainText(`Slot for ${name} cancelled.`);
    await expect(row).toHaveAttribute("data-phase", "cancelled");
    await expect(row.getByTestId("featured-payment")).toContainText("£120.00");
    await expect(row.getByTestId("featured-move")).toHaveCount(0);
    await v.goto("/offers");
    await expect(v.getByRole("heading", { level: 1, name: "Offers" })).toBeVisible();
    await expect(
      v.getByTestId("offers-featured").getByTestId("feed-offer").filter({ hasText: title }),
    ).toHaveCount(0);
    await v.goto(`/offers/${offerId ?? ""}`);
    await expect(v.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(v.getByTestId("offer-featured")).toHaveCount(0);
    await visitor.close();
  });
});
