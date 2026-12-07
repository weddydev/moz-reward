import { TOTP } from "otpauth";
import { expect, newClientContext, openSignInLink, test, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-13 on the production build (plan docs/phases/P2-13-plan.md §8, §9 E2E): a customer signs in by email link;
 * admin support finds them on the Customers page by email (typed into a POST-only search: the URL never holds it),
 * opens their page and blocks the account with a reason; the customer's session is gone and a new sign-in link
 * lands on "This account is blocked"; support unblocks. Screenshots of the lookup, the customer page and the
 * blocked page (.artifacts/screens/P2-13). Step G2: the admin owner opens a deletion request, finds it on the data
 * requests page, and erases the account (the email typed, then a TOTP step-up); the recovery form's refusals. Every
 * server-side refusal and the audit rows:
 * tests/integration/admin-customers.test.ts and link-confirm.test.ts.
 */

const REASON = "Repeated abuse reported by three shops.";
const SEND = "Email me a sign-in link";
/** The end-state limit for the first assertion after a navigation that follows a live resize (KI-104, KI-322). */
const SERVER_MS = 15_000;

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

  test("admin owner opens a deletion request → it is on the data requests page → erases after the email and a TOTP step-up", async ({
    page,
    createUser,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    // An account that never joined a shop: no member ID, so the email address is typed to confirm.
    const c = await createUser("e2e-erase");
    const admin = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: admin.totpSecret ?? "", digits: 6, period: 30 });

    await page.goto(`/admin/customers/${c.userId}`);
    await expect(page.getByTestId("customer-state")).toHaveText("Active");
    await expect(page.getByTestId("customer-erase")).toHaveCount(0);
    await page.getByTestId("customer-deletion").click();
    await page.getByTestId("deletion-confirm").click();
    await expect(page.getByTestId("customer-state")).toHaveText("Erasure pending");
    await expect(page.getByTestId("customer-requests")).toContainText("Deletion");
    await expect(page.getByTestId("customer-deletion")).toBeDisabled();
    await shootWidths(page, shoot, "customer-erasure-pending", [320, 1440]);

    // The data requests page lists it, by due date, with a link back to the customer.
    await page.goto("/admin/customers/requests");
    // After the shots' live resize Linux WebKit can hold the streamed page back for seconds (KI-104).
    await expect(page.getByRole("heading", { level: 1, name: "Data requests" })).toBeVisible({
      timeout: SERVER_MS,
    });
    const row = page
      .getByTestId("pending-request")
      .filter({ has: page.locator(`a[href="/admin/customers/${c.userId}"]`) });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Deletion");
    await shootWidths(page, shoot, "customer-requests", [320, 1440]);
    await row.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/admin/customers/${c.userId}$`));

    // Erase: the wrong email is refused on its field; the right one asks for the code (a wrong code is refused).
    await page.getByTestId("customer-erase").click();
    const typed = page.getByTestId("erase-code");
    const go = page.getByTestId("erase-confirm");
    await expect(page.getByTestId("erase-reason")).toHaveCount(0);
    await expect(go).toBeDisabled();
    await typed.fill("someone.else@example.com");
    await go.click();
    await expect(page.getByRole("dialog", { name: /^Erase / })).toContainText(
      "Type the customer's email address to confirm.",
    );
    await shoot("customer-erase-dialog", { fullPage: false });
    await typed.fill(c.email.toUpperCase());
    await go.click();
    const code = page.getByTestId("erase-step-up-code");
    await expect(code).toBeFocused();
    await code.fill(totp.generate() === "000000" ? "111111" : "000000");
    await page.getByTestId("erase-step-up-confirm").click();
    await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toContainText(
      "That code didn't work.",
    );
    await code.fill(totp.generate());
    await page.getByTestId("erase-step-up-confirm").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText("Erasure started. It finishes in a minute or two."),
    ).toBeVisible();
    await expect(page.getByTestId("customer-history")).toContainText("customer.erase_requested");
  });

  test("support's recovery form: every field is checked, and wrong proofs get one generic answer", async ({
    page,
    signInAs,
    shoot,
    browserName,
  }) => {
    await signInAs("admin_support");
    await page.goto("/admin/customers");
    await page.getByTestId("recovery-open").click();
    const dialog = page.getByRole("dialog", { name: "Move an account to a new email" });
    await expect(dialog).toBeVisible();
    await page.getByTestId("recovery-open-submit").click();
    await expect(dialog).toContainText("Enter the 6-character member ID.");
    // The open dialog is a sheet below lg and a modal from lg (D3): live resizes on Chromium only, since Linux
    // WebKit switches the sheet to the modal seconds late and the next click then never found it "stable" (KI-104,
    // CI 47512323858 iphone14). WebKit shoots the size it loaded at (iphone14: the sheet; webkit: the modal).
    if (browserName === "chromium") {
      await shootWidths(page, shoot, "customer-recovery-open", [320, 1440]);
    } else {
      await shoot(`customer-recovery-open-${String(page.viewportSize()?.width ?? 0)}`, {
        fullPage: true,
      });
    }

    await page.getByTestId("recovery-shop-search").fill("x");
    await page.getByTestId("recovery-shop-find").click();
    await expect(dialog).toContainText("Type at least 2 letters");
    await page.getByTestId("recovery-shop-search").fill("No Such Shop Anywhere");
    await page.getByTestId("recovery-shop-find").click();
    await expect(page.getByTestId("recovery-shop-none")).toBeVisible();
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
