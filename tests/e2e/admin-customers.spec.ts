import { expect, newClientContext, openSignInLink, test, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-13 on the production build (plan docs/phases/P2-13-plan.md §8, §9 E2E): a customer signs in by email link;
 * admin support finds them on the Customers page by email (typed into a POST-only search: the URL never holds it),
 * opens their page and blocks the account with a reason; the customer's session is gone and a new sign-in link
 * lands on "This account is blocked"; support unblocks. Screenshots of the lookup, the customer page and the
 * blocked page (.artifacts/screens/P2-13). Every server-side refusal and the audit rows:
 * tests/integration/admin-customers.test.ts and link-confirm.test.ts.
 */

const REASON = "Repeated abuse reported by three shops.";
const SEND = "Email me a sign-in link";

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shootWidths(
  page: Page,
  shoot: (name: string, opts?: { fullPage?: boolean }) => Promise<string>,
  name: string,
  widths: readonly number[],
): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

async function sendLink(page: Page, email: string): Promise<void> {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: SEND }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
}

test.describe("[P2-13] admin customers", () => {
  test("support finds a customer by email → blocks them → their session ends and sign-in is refused → support unblocks", async ({
    page,
    browser,
    baseURL,
    mail,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(150_000);
    const email = uniqueEmail("e2e-blocked");

    // The customer signs in in their own browser.
    const theirs = await newClientContext(browser, baseURL!);
    const customer = await theirs.newPage();
    await sendLink(customer, email);
    await openSignInLink(customer, mail.firstLink((await mail.latestTo(email)).text) ?? "");
    await expect(customer).toHaveURL(/\/wallet$/);

    // Support looks them up: nothing is read until they search, and the search stays out of the URL.
    await signInAs("admin_support");
    await page.goto("/admin/customers");
    await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
    await expect(page.getByTestId("customers-start")).toBeVisible();
    await shootWidths(page, shoot, "customers-start", [320, 1440]);
    await page.getByTestId("customers-search").fill(email.toUpperCase());
    await page.getByTestId("customers-apply").click();
    await expect(page.getByTestId("customer-row")).toHaveCount(1);
    expect(page.url()).not.toContain("e2e-blocked");
    await shootWidths(page, shoot, "customers-found", [320, 1440]);
    const userId = await page.getByTestId("customer-row").getAttribute("data-user-id");

    // An unusable search says why, without searching.
    await page.getByTestId("customers-search").fill("x");
    await page.getByTestId("customers-apply").click();
    await expect(page.getByText("Nothing to search for")).toBeVisible();

    await page.goto(`/admin/customers/${userId ?? ""}`);
    await expect(page.getByTestId("customer-state")).toHaveText("Active");
    await expect(page.getByTestId("customer-profile")).toContainText(email);
    await shootWidths(page, shoot, "customer-detail", [320, 1440]);

    // Block: a reason of at least 10 characters.
    await page.getByTestId("customer-block").click();
    const confirm = page.getByTestId("block-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("block-reason").fill("Too short");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("block-reason").fill(REASON);
    await confirm.click();
    await expect(page.getByTestId("customer-state")).toHaveText("Blocked");
    await expect(page.getByTestId("customer-blocks")).toContainText(REASON);
    await expect(page.getByTestId("customer-history")).toContainText("customer.block");
    await shootWidths(page, shoot, "customer-blocked", [320, 1440]);

    // Their session is gone: the wallet sends them to sign in. The old wallet page's stream may notice first and
    // navigate on its own (WebKit then reports our goto as interrupted), so leave that page before checking.
    await customer.goto("about:blank");
    await customer.goto("/wallet");
    await expect(customer).toHaveURL(/\/sign-in/);
    // A new link is refused with the support message, and makes no session.
    await sendLink(customer, email);
    // Wait for the second email: until it lands, "latest" is the first (already used) link.
    await expect.poll(() => mail.countTo(email), { timeout: 10_000 }).toBe(2);
    const link = mail.firstLink((await mail.latestTo(email)).text) ?? "";
    await openSignInLink(customer, link);
    await expect(customer).toHaveURL(/\/sign-in\/link-expired\?error=BLOCKED$/);
    await expect(
      customer.getByRole("heading", { level: 1, name: "This account is blocked" }),
    ).toBeVisible();
    await customer.goto("/wallet");
    await expect(customer).toHaveURL(/\/sign-in/);
    await theirs.close();

    // The blocked page as the customer sees it (public: the admin's own session doesn't change it).
    await page.goto("/sign-in/link-expired?error=BLOCKED");
    await shootWidths(page, shoot, "sign-in-blocked", [320, 390, 1440]);

    // Support unblocks with a reason.
    await page.goto(`/admin/customers/${userId ?? ""}`);
    await page.getByTestId("customer-unblock").click();
    await page.getByTestId("unblock-reason").fill("Spoke to them; the shops agree to lift it.");
    await page.getByTestId("unblock-confirm").click();
    await expect(page.getByTestId("customer-state")).toHaveText("Active");
  });

  test("moderator and finance get the not-allowed page for Customers", async ({
    page,
    signInAs,
  }) => {
    for (const role of ["admin_moderator", "admin_finance"] as const) {
      await signInAs(role);
      await page.goto("/admin/customers");
      await expect(page.getByTestId("customers-lookup")).toHaveCount(0);
    }
  });
});
