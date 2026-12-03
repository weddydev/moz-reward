import { randomBytes } from "node:crypto";
import { TOTP } from "otpauth";
import { apply } from "./support/applications";
import {
  expect,
  newClientContext,
  storeConsent,
  test,
  testApiHeaders,
  uniqueEmail,
} from "./support/test";
import type { APIRequestContext, Page, Request } from "@playwright/test";

/**
 * P2-09 on the production build, journey 10 (TESTING §3): a shop applies on /join; the admin owner sets the invoice
 * details, opens the application (screen 20), adds a note and activates it with a TOTP step-up; the worker's jobs
 * (run by `/api/test/application-jobs`: E2E runs no worker) send the activation mail with the owner invite and the
 * invoice mail; the owner accepts the invite, turns on two-step verification and signs in with a code; the invoice
 * downloads for the owner and on Plans & payments. Then a rejection (support) with its mail, the passkey-only
 * admin's "add an authenticator" answer, and the moderator's not-allowed page. Screenshots of Applications, the
 * application and Plans & payments at 320, 390 and 1440 (.artifacts/screens/P2-09).
 */

const PASSWORD = "a-strong-owner-password-2026";

/** Opens the named application from the Pending tab; returns its id. */
async function openApplication(page: Page, business: string): Promise<string> {
  await page.goto("/admin/applications");
  await expect(page.getByRole("heading", { level: 1, name: "Applications" })).toBeVisible();
  await page.getByTestId("application-link").filter({ hasText: business }).click();
  await expect(page).toHaveURL(/\/admin\/applications\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: business })).toBeVisible();
  return page.url().split("/").at(-1) ?? "";
}

async function runJobs(request: APIRequestContext, applicationId: string): Promise<string[]> {
  const res = await request.post("/api/test/application-jobs", {
    data: { applicationId },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { ran: string[] }).ran;
}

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
): Promise<void> {
  // The page itself, not its loading skeleton.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    // From the top, so the sticky sidebar and header sit where they do on arrival.
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`);
  }
  if (before) await page.setViewportSize(before);
}

/**
 * KI-52: a `goto` while the router's refresh after a server action is still streaming cancels it, and WebKit logs
 * "Failed to fetch RSC payload". `refreshed()` waits for a new refresh (an `_rsc=` request that isn't a prefetch)
 * to start (the router queues it behind the action) and for no `_rsc=` request to be left open.
 */
function trackRsc(page: Page): { mark: () => number; refreshed: (mark: number) => Promise<void> } {
  const open = new Set<Request>();
  let started = 0;
  page.on("request", (r) => {
    if (!r.url().includes("_rsc=")) return;
    open.add(r);
    // Only the refresh counts: the nav links' prefetches (`next-router-prefetch`) restart around it too, and
    // under load they can start and finish before the refresh is sent.
    if (!r.headers()["next-router-prefetch"]) started += 1;
  });
  page.on("requestfinished", (r) => open.delete(r));
  page.on("requestfailed", (r) => open.delete(r));
  return {
    mark: () => started,
    refreshed: async (mark) => {
      await expect.poll(() => started > mark && open.size === 0, { timeout: 15_000 }).toBe(true);
    },
  };
}

const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

const tagUid = (): string => `04${randomBytes(6).toString("hex").toUpperCase()}`;

test.describe("[P2-09] [J10] applications, activation and Plans & payments", () => {
  test("apply → admin activates with a TOTP step-up → owner invite and invoice mails → owner signs in with TOTP", async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
    shoot,
  }) => {
    // A public form, three admin pages at three widths, and a full owner enrolment and sign-in (KI-10).
    test.setTimeout(180_000);
    const suffix = randomBytes(3).toString("hex");
    const business = `Brew & Bloom ${suffix}`;
    const email = uniqueEmail("j10-owner");
    await apply(page, business, email);

    const rsc = trackRsc(page);
    const admin = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: admin.totpSecret ?? "", digits: 6, period: 30 });

    // The invoice details card (admin owner edits; activations wait for it).
    await page.goto("/admin/plans");
    const card = page.getByTestId("invoice-details-form");
    await card.getByTestId("invoice-supplier-name").fill("Moz Rewards Ltd");
    await card.getByTestId("invoice-company-number").fill("12345678");
    await card.getByTestId("invoice-supplier-address").fill("2 Market Street, London, E1 6AN");
    let mark = rsc.mark();
    await card.getByTestId("invoice-details-save").click();
    await expect(toasts(page)).toContainText("Invoice details saved.");
    await rsc.refreshed(mark);

    const applicationId = await openApplication(page, business);
    await expect(page.getByTestId("application-status")).toHaveText("Pending");
    await expect(page.getByTestId("application-details")).toContainText(email);
    await expect(page.getByTestId("application-details")).toContainText("SC123456");
    await expect(page.getByTestId("application-plan")).toContainText("Monthly");

    // A note, kept on the application.
    await page.getByTestId("application-note-input").fill("Called them: payment by bank transfer.");
    await page.getByTestId("application-note-add").click();
    await expect(page.getByTestId("application-note")).toContainText(
      "Called them: payment by bank transfer.",
    );

    // The checklist follows the form; the defaults are the applied plan, today, one month and the listed price.
    await expect(page.getByTestId("activation-amount")).toHaveValue("19.00");
    const checklist = page.getByTestId("activation-checklist");
    await expect(checklist.locator("li[data-done]")).toHaveCount(3);
    await page.getByTestId("activation-tag").fill(tagUid());
    await expect(checklist.locator("li[data-done]")).toHaveCount(4);
    await page.getByTestId("activation-reference").fill(`BT-${suffix}`);

    // Phones: the actions stay on screen at the top of a long form (sticky).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await expect(page.getByTestId("activation-submit")).toBeInViewport();
    await shootWidths(page, shoot, "application-pending");

    // A wrong code keeps the application pending; the right one activates it.
    await page.getByTestId("activation-submit").click();
    const code = page.getByTestId("step-up-code");
    await expect(code).toBeFocused();
    await code.fill(totp.generate() === "000000" ? "111111" : "000000");
    await page.getByTestId("step-up-confirm").click();
    await expect(page.getByText("That code didn't work.")).toBeVisible();
    await shoot("application-step-up", { fullPage: false });
    await code.fill(totp.generate());
    mark = rsc.mark();
    await page.getByTestId("step-up-confirm").click();
    await expect(page.getByTestId("application-status")).toHaveText("Activated", {
      timeout: 15_000,
    });
    const outcome = page.getByTestId("application-outcome");
    await expect(outcome.getByTestId("outcome-plan")).toContainText("Monthly, until");
    await rsc.refreshed(mark);
    const shopHref = await outcome.getByTestId("outcome-shop-link").getAttribute("href");
    expect(shopHref).toMatch(/^\/s\/[A-Z0-9-]+$/);
    await shootWidths(page, shoot, "application-activated");
    // M5: while the owner hasn't joined, the admin owner can send the invite again (the job below mails it).
    await expect(outcome.getByTestId("outcome-owner-invite")).toContainText(email);
    await outcome.getByTestId("owner-invite-resend").click();
    await expect(toasts(page)).toContainText("A new owner invite is on its way.");

    // The shop exists and is public.
    const landing = await page.request.get(shopHref ?? "");
    expect(landing.status()).toBe(200);

    // The worker's jobs: the invite mail and the invoice (stub PDF) with its mail.
    const ran = await runJobs(page.request, applicationId);
    expect(ran).toEqual(expect.arrayContaining(["pdf:invoice", "email:shop-activated"]));
    const welcome = await mail.latestTo(email, { subject: "is approved" });
    expect(welcome.subject).toBe(`${business} is approved: welcome to Moz Rewards`);
    expect(welcome.text).toContain("Hi Aisha,");
    const invite = welcome.text.match(
      /https?:\/\/\S+\/staff\/invite\?token=[A-Za-z0-9_-]{43}/,
    )?.[0];
    expect(invite, "invite link").toBeTruthy();
    const invoiceMail = await mail.latestTo(email, { subject: "Moz Rewards invoice" });
    expect(invoiceMail.subject).toMatch(/^Moz Rewards invoice MOZ-\d{6,}$/);
    expect(invoiceMail.text).toContain("£19.00");
    const invoiceLink = invoiceMail.text.match(
      /https?:\/\/\S+\/api\/shops\/[0-9a-f-]{36}\/invoices\/[0-9a-f-]{36}/,
    )?.[0];
    expect(invoiceLink, "invoice link").toBeTruthy();

    // Plans & payments: the new plan (renewable) and its invoice, downloadable by the admin.
    await page.goto("/admin/plans");
    const planRow = page.getByTestId("plan-row").filter({ hasText: business });
    await expect(planRow).toHaveCount(1);
    await expect(planRow.getByTestId("plan-renew")).toBeVisible();
    const invoiceRow = page.getByTestId("invoice-row").filter({ hasText: business });
    await expect(invoiceRow).toHaveCount(1);
    const download = await invoiceRow.getByTestId("invoice-download").getAttribute("href");
    const adminPdf = await page.request.get(download ?? "", { maxRedirects: 0 });
    expect(adminPdf.status()).toBe(303);
    await shootWidths(page, shoot, "plans");

    // A renewal payment for two months extends the expiry and issues a second invoice.
    const expiresBefore = (await planRow.getByTestId("plan-expires").innerText()).trim();
    await planRow.getByTestId("plan-renew").click();
    const renewal = page.getByTestId("renewal-dialog");
    await renewal.getByTestId("renewal-months").selectOption("2");
    await expect(renewal.getByTestId("renewal-amount")).toHaveValue("38.00");
    await expect(renewal).toContainText("New expiry:");
    await renewal.getByTestId("renewal-reference").fill(`BT-R-${suffix}`);
    await page.getByTestId("renewal-save").click();
    await expect(toasts(page)).toContainText(`Renewal recorded for ${business}: now until`);
    await expect(planRow.getByTestId("plan-expires")).not.toHaveText(expiresBefore);
    await expect(invoiceRow).toHaveCount(2);

    // The owner accepts the invite: password, two-step verification, then signs in with a code.
    const owner = await newClientContext(browser, baseURL ?? "");
    try {
      const p = await owner.newPage();
      await p.goto(new URL(invite ?? "").pathname + new URL(invite ?? "").search);
      await expect(p).toHaveURL(/\/staff\/invite$/);
      await expect(p.getByTestId("invite-intro")).toContainText(business);
      await p.getByLabel("Your name").fill("Aisha Khan");
      await p.getByLabel("Choose a password").fill(PASSWORD);
      await p.getByLabel("Type it again").fill(PASSWORD);
      await p.getByRole("button", { name: "Continue" }).click();
      // Continue hashes the new password (Argon2id) and then signs in with it (a second hash check): past 5 s
      // under a loaded gate (local Linux Chromium, 3 Dec), like accepting below.
      await expect(p.getByTestId("invite-enrol")).toBeVisible({ timeout: 15_000 });
      await p.getByLabel("Confirm your password").fill(PASSWORD);
      await p.getByRole("button", { name: "Set up two-step verification" }).click();
      await p.getByText("Can't scan? Enter this key").click();
      const secret = (await p.locator("details code").innerText()).trim();
      const ownerTotp = new TOTP({ secret, digits: 6, period: 30 });
      await p.getByLabel("6-digit code").fill(ownerTotp.generate());
      await p.getByRole("button", { name: "Turn on two-step verification" }).click();
      // Accepting hashes the password and joins the shop in one action: slower than 5 s when every project runs.
      await expect(p).toHaveURL(/\/staff\/sign-in\?joined=1/, { timeout: 15_000 });
      await p.getByLabel("Email").fill(email);
      await p.getByLabel("Password").fill(PASSWORD);
      await p.getByRole("button", { name: "Continue" }).click();
      await p
        .getByLabel("6-digit code from your authenticator app")
        .fill(ownerTotp.generate({ timestamp: Date.now() + 30_000 }));
      await p.getByRole("button", { name: "Verify" }).click();
      await expect(p).toHaveURL(/\/dashboard$/, { timeout: 15_000 });
      // The invoice mail's link works for the signed-in owner.
      const ownerPdf = await p.request.get(new URL(invoiceLink ?? "").pathname, {
        maxRedirects: 0,
      });
      expect(ownerPdf.status()).toBe(303);
    } finally {
      await owner.close();
    }
  });

  test("support rejects with a reason (mail sent); a passkey-only finance admin is told to add an authenticator; moderators can't open Applications", async ({
    page,
    baseURL,
    signInAs,
    mail,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const suffix = randomBytes(3).toString("hex");
    const rejected = `Corner Shop ${suffix}`;
    const rejectedEmail = uniqueEmail("j10-reject");
    const other = `Daily Grind ${suffix}`;
    await apply(page, rejected, rejectedEmail);
    await apply(page, other, uniqueEmail("j10-other"));

    const rsc = trackRsc(page);
    await signInAs("admin_support");
    const applicationId = await openApplication(page, rejected);
    // Support reads and rejects; activation is owner/finance only.
    await expect(page.getByTestId("activation-panel")).toHaveCount(0);
    await expect(page.getByTestId("activation-submit")).toHaveCount(0);
    await page.getByTestId("reject-open").click();
    await page.getByTestId("reject-reason").fill("Too short");
    await expect(page.getByTestId("reject-confirm")).toBeDisabled();
    const reason = "We can only take shops with a UK street address for now.";
    await page.getByTestId("reject-reason").fill(reason);
    const mark = rsc.mark();
    await page.getByTestId("reject-confirm").click();
    await expect(page.getByTestId("application-status")).toHaveText("Rejected");
    await rsc.refreshed(mark);
    await expect(page.getByTestId("outcome-reason")).toHaveText(reason);
    expect(await runJobs(page.request, applicationId)).toEqual(["email:application-rejected"]);
    const sent = await mail.latestTo(rejectedEmail, {
      subject: "About your Moz Rewards application",
    });
    expect(sent.subject).toBe("About your Moz Rewards application");
    expect(sent.text).toContain(reason);
    // The Rejected tab lists it.
    await page.goto("/admin/applications?tab=rejected");
    await expect(page.getByTestId("application-link").filter({ hasText: rejected })).toHaveCount(1);
    await shootWidths(page, shoot, "applications-rejected-tab");

    // Finance without an authenticator app (passkey-only) can't activate: the dialog says what to do.
    await page.context().clearCookies();
    await storeConsent(page.context(), baseURL ?? "");
    await signInAs("admin_finance");
    await openApplication(page, other);
    await expect(page.getByTestId("reject-open")).toHaveCount(0);
    await page.getByTestId("activation-tag").fill(tagUid());
    await page.getByTestId("activation-submit").click();
    await page.getByTestId("step-up-code").fill("123456");
    await page.getByTestId("step-up-confirm").click();
    await expect(page.getByTestId("step-up-blocked")).toContainText(
      "Activating a shop needs an authenticator app",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("application-status")).toHaveText("Pending");
    await page.goto("/admin/applications");
    await shootWidths(page, shoot, "applications");

    // Moderators: the not-allowed page, list and detail alike.
    await page.context().clearCookies();
    await storeConsent(page.context(), baseURL ?? "");
    await signInAs("admin_moderator");
    expect((await page.goto("/admin/applications"))?.status()).toBe(403);
    expect((await page.goto(`/admin/applications/${applicationId}`))?.status()).toBe(403);
    expect((await page.goto("/admin/plans"))?.status()).toBe(403);
  });
});
