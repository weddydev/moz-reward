import { randomBytes } from "node:crypto";
import { TOTP } from "otpauth";
import { demoModeOn } from "./support/demo-mode";
import { relay } from "./support/relay";
import { trackRsc } from "./support/rsc";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { Browser, Page } from "@playwright/test";

/**
 * IC-7 (production build), one journey per country outside the UK: a shop applies on /join, the admin owner activates
 * it with its tax number, its invoice mail and renewal are in its own currency, a customer joins with the terms and
 * 18+, earns, redeems, and a Featured slot is paid in that currency. No "£" on any of these screens. The countries are
 * on for this spec's own requests only (`x-test-flags: demo-mode`), as in join-countries.spec.ts. The money and age
 * rules themselves are tests/integration/{billing-countries,join-countries}.test.ts. Screenshots in Chromium only
 * (.artifacts/screens/IC-7).
 */

// A click that can't land fails here with its line, not at the end of the whole test.
test.use({ realtime: true, actionTimeout: 20_000 });
/** An approval, a join or an activation under parallel workers on a laptop can take seconds. */
const SERVER_MS = 15_000;

const COUNTRIES = [
  {
    code: "SA",
    name: "Saudi Arabia",
    town: "Riyadh",
    shopPhone: "011 234 5678",
    mobile: "050 123 4567",
    taxNumber: "300000000000003",
    /** The provisional prices 0166 saves (T-29). */
    listed: "SAR 95",
    monthly: "95.00",
    paid: "SAR 95.00",
    featured: { typed: "450.50", shown: "SAR 450.50" },
  },
  {
    code: "IN",
    name: "India",
    town: "New Delhi",
    shopPhone: "011 2345 6789",
    mobile: "98765 43210",
    taxNumber: "27AAPFU0939F1ZV",
    listed: "₹1,999",
    monthly: "1999.00",
    paid: "₹1,999.00",
    /** Mail and PDF write the code: Helvetica has no "₹". */
    mailed: "INR 1,999.00",
    featured: { typed: "9500", shown: "₹9,500.00" },
  },
  {
    code: "PK",
    name: "Pakistan",
    town: "Karachi",
    shopPhone: "021 3456 7890",
    mobile: "0301 2345678",
    taxNumber: "1234567-8",
    listed: "PKR 6,999",
    monthly: "6999.00",
    paid: "PKR 6,999.00",
    featured: { typed: "33000", shown: "PKR 33,000.00" },
  },
] as const;

type Country = (typeof COUNTRIES)[number];

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

/** The visible text of `where` has no pound sign (non-breaking spaces read as spaces). */
async function noPounds(page: Page, selector = "main"): Promise<void> {
  await expect(page.locator(selector).first()).not.toContainText("£");
}

async function shootWidths(page: Page, name: string, widths = [390, 1440]): Promise<void> {
  if (test.info().project.name !== "chromium" && test.info().project.name !== "desktop1440") return;
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      )
      .toBeLessThanOrEqual(0);
    await page.screenshot({
      path: `.artifacts/screens/IC-7/${name}-${String(width)}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  if (before) await page.setViewportSize(before);
}

/** The application form filled in for a shop abroad; the pin is nudged from the country's middle. */
async function applyAbroad(page: Page, c: Country, business: string, email: string): Promise<void> {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
  await page.goto("/join");
  await expect(page.getByTestId("join-submit")).toBeEnabled();
  await page.getByTestId("join-country").selectOption(c.code);
  await expect(page.getByTestId("join-plan-monthly")).toContainText(c.listed);
  await noPounds(page);
  await page.getByTestId("join-business-name").fill(business);
  await page.getByTestId("join-category").selectOption("cafe");
  await page.getByTestId("join-owner-name").fill("Aisha Khan");
  await page.getByTestId("join-email").fill(email);
  await page.getByTestId("join-phone").fill(c.shopPhone);
  await page.getByTestId("join-address-1").fill("12 Main Road");
  await page.getByTestId("join-town").fill(c.town);
  await page.getByTestId("join-terms").check();
  await page.getByTestId("join-pin-map").focus();
  await page.keyboard.press("ArrowUp");
  await shootWidths(page, `join-${c.code}`);
  await page.getByTestId("join-submit").click();
  await expect(page.getByTestId("join-received")).toBeVisible({ timeout: SERVER_MS });
  await page.unrouteAll({ behavior: "ignoreErrors" });
}

/** Another device with its own session, the countries on. */
async function device(
  browser: Browser,
  baseURL: string,
  data: Record<string, unknown>,
): Promise<{ page: Page; userId: string; close: () => Promise<void> }> {
  const context = await newClientContext(browser, baseURL);
  const page = await context.newPage();
  await demoModeOn(page);
  const { userId } = await post<{ userId: string }>(page, "session", data);
  return { page, userId, close: () => context.close() };
}

for (const c of COUNTRIES) {
  test(`[IC-7] ${c.name}: apply, activate, invoice, join, earn, redeem and Featured, all in its own currency`, async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
  }) => {
    // Three devices and about fifteen loads (KI-10).
    test.setTimeout(240_000);
    const base = baseURL ?? "";
    const tag = randomBytes(3).toString("hex");
    const business = `${c.town} Roasters ${tag}`;
    const email = uniqueEmail(`ic7-${c.code.toLowerCase()}`);
    // Each save refreshes the page behind its message: a load before that has ended cancels it in WebKit (KI-52).
    const rsc = trackRsc(page);
    await demoModeOn(page);
    await applyAbroad(page, c, business, email);

    // The admin owner: supplier details, then the application with its tax number.
    const admin = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: admin.totpSecret ?? "", digits: 6, period: 30 });
    await page.goto("/admin/plans");
    await expect(page.getByTestId("plan-price-SAR-monthly")).toBeEnabled({ timeout: SERVER_MS });
    const details = page.getByTestId("invoice-details-form");
    await details.getByTestId("invoice-supplier-name").fill("Moz Rewards Ltd");
    await details.getByTestId("invoice-company-number").fill("12345678");
    await details.getByTestId("invoice-supplier-address").fill("2 Market Street, London, E1 6AN");
    let mark = rsc.mark();
    await details.getByTestId("invoice-details-save").click();
    await expect(toasts(page)).toContainText("Invoice details saved.");
    await rsc.refreshed(mark);

    await page.goto("/admin/applications");
    await page.getByTestId("application-link").filter({ hasText: business }).click();
    await expect(page.getByRole("heading", { level: 1, name: business })).toBeVisible();
    const applicationId = page.url().split("/").at(-1) ?? "";
    await expect(page.getByTestId("activation-amount")).toHaveValue(c.monthly);
    await page.getByTestId("activation-tax-number").fill(c.taxNumber);
    await page.getByTestId("activation-tag").fill(`04${randomBytes(6).toString("hex")}`);
    await noPounds(page);
    await shootWidths(page, `application-${c.code}`);
    await page.getByTestId("activation-submit").click();
    await page.getByTestId("step-up-code").fill(totp.generate());
    mark = rsc.mark();
    await page.getByTestId("step-up-confirm").click();
    await expect(page.getByTestId("application-status")).toHaveText("Activated", {
      timeout: SERVER_MS,
    });
    const shopHref =
      (await page.getByTestId("outcome-shop-link").getAttribute("href", { timeout: SERVER_MS })) ??
      "";
    const shopCode = shopHref.split("/").at(-1) ?? "";
    await rsc.refreshed(mark);

    // The invoice goes through the job an older release doesn't know (H1), and its mail names the right amount.
    const { ran } = await post<{ ran: string[] }>(page, "application-jobs", { applicationId });
    expect(ran).toContain("pdf:invoice-intl");
    expect(ran).not.toContain("pdf:invoice");
    const invoiceMail = await mail.latestTo(email, { subject: "Moz Rewards invoice" });
    const mailText = invoiceMail.text.replace(/\u00a0/g, " ");
    expect(mailText).toContain("mailed" in c ? c.mailed : c.paid);
    expect(mailText).not.toContain("£");
    const shopId = /\/api\/shops\/([0-9a-f-]{36})\/invoices\//.exec(invoiceMail.text)?.[1] ?? "";
    expect(shopId, "shop id in the invoice link").not.toBe("");

    // Plans & payments: the invoice in the shop's currency, the renewal starting from the listed price.
    await page.goto("/admin/plans");
    await expect(page.getByTestId("invoice-row").filter({ hasText: business })).toContainText(
      c.paid,
    );
    if (c.code === "SA") await shootWidths(page, "admin-plans", [320, 390, 1440]);
    await page
      .getByTestId("plan-row")
      .filter({ hasText: business })
      .getByTestId("plan-renew")
      .click();
    const renewal = page.getByTestId("renewal-dialog");
    await expect(renewal.getByTestId("renewal-amount")).toHaveValue(c.monthly);
    await expect(renewal).not.toContainText("£");
    await page.keyboard.press("Escape");
    await expect(renewal).toBeHidden();

    // The admin's shop page shows the tax number and the money in the shop's currency.
    await page.goto(`/admin/shops/${shopId}`);
    await expect(
      page.getByTestId("settings-tax-number").getByRole("textbox", { name: "Tax number" }),
    ).toHaveValue(c.taxNumber);
    await noPounds(page);
    if (c.code === "SA") await shootWidths(page, "admin-shop");

    const owner = await device(browser, base, { role: "owner", shopId });
    const member = await device(browser, base, { role: "customer", profile: false });
    try {
      // The owner sees the same number, and no UK VAT field.
      await owner.page.goto("/dashboard/settings");
      await expect(
        owner.page.getByTestId("settings-tax-number").getByRole("textbox", { name: "Tax number" }),
      ).toHaveValue(c.taxNumber);
      await expect(owner.page.getByLabel(/VAT number/)).toHaveCount(0);
      if (c.code === "SA") await shootWidths(owner.page, "settings", [320, 390, 1440]);

      // A customer with a local number joins: the terms and the birth month and year.
      const memberRsc = trackRsc(member.page);
      await member.page.goto(`/s/${shopCode}?join=1`);
      const sheet = member.page.getByRole("dialog", { name: `Join ${business}` });
      await expect(sheet).toBeVisible();
      await sheet.getByLabel("Full name").fill("Omar Khan");
      await sheet.getByLabel("Mobile number", { exact: true }).fill(c.mobile);
      await sheet.getByTestId("age-month").selectOption("3");
      await sheet.getByTestId("age-year").selectOption("1990");
      await sheet.getByTestId("join-terms").check();
      await sheet.getByTestId("join-submit").click();
      await expect(sheet.getByTestId("age-double-check")).toBeVisible();
      const joining = memberRsc.mark();
      await sheet.getByTestId("join-submit").click();
      await expect(member.page).toHaveURL(`/shops/${shopId}?welcome=1`, { timeout: SERVER_MS });
      await memberRsc.refreshed(joining);

      // Earn: asked for on the phone, approved by the team.
      await member.page.goto(`/shops/${shopId}`);
      await member.page.getByTestId("request-points").click();
      await expect(member.page.getByTestId("request-pending")).toBeVisible({ timeout: SERVER_MS });
      await owner.page.goto("/dashboard/requests");
      await owner.page.getByRole("button", { name: "Approve Omar Khan" }).click();
      const form = owner.page.getByTestId("approve-form");
      await expect(form).toBeVisible();
      await expect(form).not.toContainText("£");
      await form.getByTestId("approve-submit").click();
      await expect(toasts(owner.page)).toContainText("Approved: +100 gold for Omar Khan.", {
        timeout: SERVER_MS,
      });

      // Four more visits make half an ingot, the café template's first reward. The member's app celebrates them
      // when it opens; the member closes that, redeems, and the team types the code.
      for (let i = 0; i < 4; i++)
        await post(member.page, "approve-visit", { shopId, userId: member.userId });
      await member.page.goto(`/vault/${shopId}`);
      const moment = member.page.getByTestId("celebration");
      await expect(moment).toBeVisible({ timeout: SERVER_MS });
      await member.page.keyboard.press("Escape");
      await expect(moment).toHaveCount(0);
      const ready = member.page.getByTestId("vault-rewards").getByTestId("reward-ready");
      await expect(ready).toHaveCount(1, { timeout: SERVER_MS });
      await ready.getByTestId("reward-redeem").click();
      await member.page.getByTestId("redeem-sheet").getByTestId("redeem-button").click();
      const digits = member.page.getByTestId("redeem-code").getByRole("img");
      await expect(digits).toHaveAttribute("aria-label", /^Redeem code( \w){6}$/, {
        timeout: SERVER_MS,
      });
      const code = ((await digits.getAttribute("aria-label")) ?? "")
        .replace("Redeem code", "")
        .replace(/\s/g, "");
      await owner.page.goto("/dashboard/requests");
      const field = owner.page.getByTestId("redeem-confirm-code");
      await expect(field).toBeEnabled();
      await field.fill(code);
      await expect(field).toHaveValue(code);
      await owner.page.getByTestId("redeem-confirm-submit").click();
      await expect(owner.page.getByTestId("redeem-confirmed")).toContainText("Redeemed:", {
        timeout: SERVER_MS,
      });
      await relay(owner.page.request, shopId);
    } finally {
      await owner.close();
      await member.close();
    }

    // Featured, paid in the shop's currency (other specs fill the hour, so room is made before each try).
    await post(page, "offers", { shopId, offers: [{ title: `Free coffee ${tag}` }] });
    await page.goto("/admin/featured");
    const row = page.getByTestId("featured-row").filter({ hasText: shopCode });
    await expect(async () => {
      await post(page, "featured-room", { hours: 3 });
      await page.getByTestId("featured-book").click();
      const dialog = page.getByRole("dialog", { name: "Book a Featured slot" });
      await dialog.getByTestId("featured-shop-code").fill(shopCode);
      const date = await dialog.getByTestId("featured-start-date").inputValue();
      const time = await dialog.getByTestId("featured-start-time").inputValue();
      const end = new Date(Date.parse(`${date}T${time}:00Z`) + 2 * 3_600_000).toISOString();
      await dialog.getByTestId("featured-end-date").fill(end.slice(0, 10));
      await dialog.getByTestId("featured-end-time").fill(end.slice(11, 16));
      await page.getByTestId("featured-save").click();
      const full = dialog.getByTestId("featured-error");
      await expect(row.or(full).first()).toBeVisible();
      if (await full.isVisible()) {
        await page.keyboard.press("Escape");
        throw new Error("the hour is full");
      }
    }).toPass({ timeout: 45_000 });
    await row.getByTestId("featured-pay").click();
    const pay = page.getByRole("dialog", { name: `Record the payment for ${business}` });
    await expect(pay).not.toContainText("£");
    await pay.getByTestId("featured-pay-amount").fill(c.featured.typed);
    await page.getByTestId("featured-pay-save").click();
    await expect(row.getByTestId("featured-payment")).toContainText(c.featured.shown, {
      timeout: SERVER_MS,
    });
    // The slot goes again, so it takes no place from another spec's booking.
    await post(page, "featured-room", { hours: 3 });
  });
}
