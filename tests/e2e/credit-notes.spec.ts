import { TOTP } from "otpauth";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-12 step E (C-133; plan docs/phases/P2-12-plan.md §5) on the production build: the admin owner records a renewal
 * for a shop (which issues an invoice), then corrects that invoice with a credit note from Plans & payments: amount
 * and reason, a refused over-credit, then a fresh authenticator code for that invoice. The credit note is listed with
 * its PDF being prepared (E2E runs no worker; the PDF job, the download and every server-side refusal:
 * tests/integration/credit-notes.test.ts). Screenshots of the dialog and the list at 320, 390 and 1440
 * (.artifacts/screens/P2-12).
 */

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("[P2-12] credit notes", () => {
  test("admin owner corrects an invoice with a credit note after a TOTP step-up; it is listed with its PDF", async ({
    page,
    request,
    signInAs,
    shoot,
  }) => {
    // A renewal, a two-step dialog and three widths (KI-10).
    test.setTimeout(120_000);
    const owner = await signInAs("owner");
    const shopCode = owner.shopCode ?? "";
    // The earliest expiry the test API allows, so the plan is on the list's first page (soonest first).
    const plan = await request.post("/api/test/shop-plan", {
      data: { shopId: owner.shopId, expiresInDays: -60 },
      headers: testApiHeaders(),
    });
    expect(plan.status(), "shop-plan").toBe(200);

    const admin = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: admin.totpSecret ?? "", digits: 6, period: 30 });
    await page.goto("/admin/plans?type=monthly");
    const card = page.getByTestId("invoice-details-form");
    await card.getByTestId("invoice-supplier-name").fill("Moz Rewards Ltd");
    await card.getByTestId("invoice-company-number").fill("12345678");
    await card.getByTestId("invoice-supplier-address").fill("2 Market Street, London, E1 6AN");
    await card.getByTestId("invoice-details-save").click();
    await expect(toasts(page)).toContainText("Invoice details saved.");

    // A renewal issues the invoice to correct.
    const planRow = page.getByTestId("plan-row").filter({ hasText: shopCode });
    await expect(planRow).toHaveCount(1);
    await planRow.getByTestId("plan-renew").click();
    const renewal = page.getByTestId("renewal-dialog");
    await renewal.getByTestId("renewal-amount").fill("19.00");
    await page.getByTestId("renewal-save").click();
    const recorded = toasts(page).getByText(/Renewal recorded for .* Invoice MOZ-\d{6,}\./);
    await expect(recorded).toBeVisible();
    const invoiceNumber = /MOZ-\d{6,}/.exec(await recorded.innerText())?.[0] ?? "";
    expect(invoiceNumber).not.toBe("");

    const invoiceRow = page.getByTestId("invoice-row").filter({ hasText: invoiceNumber });
    await expect(invoiceRow).toHaveCount(1);
    await invoiceRow.getByTestId("credit-note-open").click();
    const amount = page.getByTestId("credit-note-amount");
    await expect(amount).toBeFocused();
    // Named: while one dialog closes and the next opens, both are in the page for a moment.
    const form = page.getByRole("dialog", { name: `Credit note for ${invoiceNumber}` });
    await expect(form).toBeVisible();

    // Too short a reason is caught here; more than the invoice by the server, on the amount field.
    await amount.fill("25.00");
    await page.getByTestId("credit-note-reason").fill("Too short");
    await page.getByTestId("credit-note-confirm").click();
    await expect(form).toContainText("Give a reason of at least 10 characters.");
    await page.getByTestId("credit-note-reason").fill("Charged for the wrong month");
    await page.getByTestId("credit-note-confirm").click();
    await expect(form).toContainText(
      "That is more than is left to credit on this invoice (£19.00).",
    );
    await shoot("credit-note-dialog", { fullPage: false });

    // The right amount asks for the authenticator code (a wrong one is refused), then issues it.
    await amount.fill("5.00");
    await page.getByTestId("credit-note-confirm").click();
    const code = page.getByTestId("credit-note-step-up-code");
    await expect(code).toBeFocused();
    await code.fill(totp.generate() === "000000" ? "111111" : "000000");
    await page.getByTestId("credit-note-step-up-confirm").click();
    await expect(page.getByRole("dialog", { name: "Confirm it's you" })).toContainText(
      "That code didn't work.",
    );
    await code.fill(totp.generate());
    await page.getByTestId("credit-note-step-up-confirm").click();
    const issued = toasts(page).getByText(
      new RegExp(`Credit note CN-\\d{4}-\\d{5,} issued against ${invoiceNumber}\\.`),
    );
    await expect(issued).toBeVisible();
    const number = /CN-\d{4}-\d{5,}/.exec(await issued.innerText())?.[0] ?? "";

    const noteRow = page.getByTestId("credit-note-row").filter({ hasText: number });
    await expect(noteRow).toHaveCount(1);
    await expect(noteRow).toContainText(invoiceNumber);
    await expect(noteRow).toContainText("£5.00");
    // [P2-16] Before the worker made the PDF there is no download link, only words (fix-qa-1212: a button that asks).
    const preparing = noteRow.getByTestId("credit-note-preparing");
    await expect(preparing).toHaveText("PDF being prepared");
    await expect(noteRow.getByTestId("credit-note-download")).toHaveCount(0);
    // Asking for the PDF before the worker made it: "being prepared" (the route also asks for it again).
    const id = ((await preparing.getAttribute("data-href")) ?? "").split("/").pop() ?? "";
    expect(
      (await page.request.get(`/api/admin/credit-notes/${id}`, { maxRedirects: 0 })).status(),
    ).toBe(409);

    const before = page.viewportSize();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.getByTestId("credit-notes").scrollIntoViewIfNeeded();
      await noHorizontalScroll(page);
      await shoot(`credit-notes-${String(width)}`, { fullPage: false });
    }
    if (before) await page.setViewportSize(before);
  });
});
