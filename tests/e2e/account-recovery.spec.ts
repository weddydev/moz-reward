import { TOTP } from "otpauth";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { APIRequestContext, Browser, BrowserContext, Page, Request } from "@playwright/test";

/**
 * P2-13 step G3b on the production build (PRODUCT §16, plan docs/phases/P2-13-plan.md §4): the whole two-admin
 * account recovery. Support opens it on the Customers page with the three proofs the customer gives (member ID,
 * mobile, last shop visited); the confirm link goes to the NEW address (Mailpit) and is confirmed on the public
 * page; a different admin (the owner) approves with a TOTP step-up; the old address gets the notice with a cancel
 * link and Me shows the 72-hour notice. Then each way to stop it: the customer's "Stop the change" in Me, and the
 * old address's emailed link; the account keeps its email, the request shows Cancelled and the other way is dead.
 * Both admins' memberships are 30 days old (approval needs ≥ 7). The worker's mails and notices run through the
 * test API (`account-recovery-jobs`). Every refusal (one admin, the same admin, before 72 h, too-new admins) and
 * completion: tests/integration/account-recovery.test.ts. Screenshots of Me's notice at 320, 390 and 1440.
 */

const ADMIN_AGE_DAYS = 30;
/** An answer of the server or a fresh load, on a busy machine: 5 s was too short at load 16 (FOLLOWUPS 502). */
const SERVER_MS = 15_000;
const LINK = /\/account\/recovery\/(confirm|cancel)#[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/;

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
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    if (width === 1440) {
      // The pointer over the content, not the side rail (which opens its labels on hover; portal-shells.spec).
      await page.mouse.move(1200, 450);
      const rail = page.locator('[data-portal-nav="side"]');
      await expect
        .poll(() => rail.evaluate((el) => getComputedStyle(el).clipPath.includes("-40px")))
        .toBe(false);
    }
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

/** An admin signed in on their own device (a separate browser context). */
async function adminDevice(
  browser: Browser,
  baseURL: string,
  role: "admin_support" | "admin_owner",
): Promise<{ context: BrowserContext; page: Page; totp: TOTP | null }> {
  const context = await newClientContext(browser, baseURL);
  const res = await context.request.post("/api/test/session", {
    data: { role, adminAgeDays: ADMIN_AGE_DAYS, ...(role === "admin_owner" ? { totp: true } : {}) },
    headers: testApiHeaders(),
  });
  expect(res.status(), `test session for ${role}`).toBe(200);
  const { totpSecret } = (await res.json()) as { totpSecret?: string };
  return {
    context,
    page: await context.newPage(),
    totp: totpSecret ? new TOTP({ secret: totpSecret, digits: 6, period: 30 }) : null,
  };
}

/** What the worker does after an admin's step: the recovery mails and notices for the customer's requests. */
async function runRecoveryJobs(request: APIRequestContext, userId: string): Promise<string[]> {
  const res = await request.post("/api/test/account-recovery-jobs", {
    data: { userId },
    headers: testApiHeaders(),
  });
  expect(res.status(), "recovery jobs").toBe(200);
  return ((await res.json()) as { ran: string[] }).ran;
}

/** Opens an emailed link as from the mail app (a fresh load) and waits until the page has read the fragment. */
async function openLink(page: Page, link: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(link);
  await expect(page.getByTestId("link-form")).toHaveAttribute("data-ready", "", {
    timeout: SERVER_MS,
  });
  expect(new URL(page.url()).hash).toBe("");
}

type Approved = {
  userId: string;
  oldEmail: string;
  newEmail: string;
  owner: Page;
  /** The old address's emailed cancel link. */
  cancelLink: string;
  close: () => Promise<void>;
};

/**
 * Support opens the recovery, the new address confirms it, the owner approves it with a step-up, and the jobs send
 * the notice to the old address and Me's notice. `page` is the customer's own (signed-in) device.
 */
async function recoverToApproved(
  page: Page,
  browser: Browser,
  baseURL: string,
  mail: { latestTo: (to: string, o?: { subject?: string }) => Promise<{ text: string }> },
  signInAs: (
    role: "customer",
  ) => Promise<{ userId: string; email: string; memberId?: string | null }>,
): Promise<Approved> {
  const me = await signInAs("customer");
  expect(me.memberId, "the customer's member ID").toMatch(/^\S{6,7}$/);
  const digits = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const seeded = await page.request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Hilltop Roasters",
      programme: true,
      memberUserId: me.userId,
      member: { phone: `+447400${digits}` },
      visits: 1,
    },
    headers: testApiHeaders(),
  });
  expect(seeded.ok()).toBe(true);
  const { shopCode } = (await seeded.json()) as { shopCode: string };
  const newEmail = uniqueEmail("e2e-recovered");

  // Support opens it with the proofs the customer gives on the phone.
  const support = await adminDevice(browser, baseURL, "admin_support");
  const sp = support.page;
  await sp.goto("/admin/customers");
  await sp.getByTestId("recovery-open").click();
  await sp.getByTestId("recovery-member-id").fill(me.memberId ?? "");
  await sp.getByTestId("recovery-phone").fill(`07400 ${digits}`);
  await sp.getByTestId("recovery-shop-search").fill(shopCode);
  await sp.getByTestId("recovery-shop-find").click();
  await expect(sp.getByRole("radio", { name: /Hilltop Roasters/ })).toBeChecked({
    timeout: SERVER_MS,
  });
  await sp.getByTestId("recovery-new-email").fill(newEmail);
  await sp.getByTestId("recovery-open-submit").click();
  await expect(sp).toHaveURL(new RegExp(`/admin/customers/${me.userId}$`), { timeout: SERVER_MS });
  const spRow = sp.getByTestId("customer-recovery");
  await expect(spRow).toContainText("Waiting for approval", { timeout: SERVER_MS });
  // The opener can't approve their own request.
  await expect(sp.getByTestId("recovery-approve")).toHaveCount(0);
  await expect(sp.getByTestId("recovery-approve-note")).toHaveText(
    "You opened it, so a different admin approves it.",
  );

  // The confirmation link goes to the NEW address; the page confirms it.
  expect(await runRecoveryJobs(page.request, me.userId)).toEqual([
    "email:account-recovery-confirm",
  ]);
  const confirmLink =
    (
      await mail.latestTo(newEmail, { subject: "Confirm your new Moz Rewards email address" })
    ).text.match(/https?:\/\/\S+/)?.[0] ?? "";
  expect(confirmLink).toMatch(LINK);
  const inbox = await newClientContext(browser, baseURL);
  const ip = await inbox.newPage();
  await openLink(ip, confirmLink);
  await ip.getByTestId("link-submit").click();
  await expect(ip).toHaveURL(/\/account\/recovery\/confirm\?result=confirmed$/, {
    timeout: SERVER_MS,
  });
  await inbox.close();

  // A second admin (the owner) approves: the confirm dialog, then the TOTP step-up for this request.
  const owner = await adminDevice(browser, baseURL, "admin_owner");
  const op = owner.page;
  await op.goto(`/admin/customers/${me.userId}`);
  const opRow = op.getByTestId("customer-recovery");
  await expect(opRow).toContainText("new address confirmed", { timeout: SERVER_MS });
  await op.getByTestId("recovery-approve").click();
  await op.getByTestId("recovery-approve-confirm").click();
  const code = op.getByTestId("recovery-step-up-code");
  await expect(code).toBeFocused({ timeout: SERVER_MS });
  await code.fill(owner.totp?.generate() ?? "");
  await op.getByTestId("recovery-step-up-confirm").click();
  await expect(opRow).toContainText("Approved, on hold", { timeout: SERVER_MS });
  await expect(opRow).toContainText("changes after");

  // The old address gets the notice with its cancel link; the customer and the admin owners get in-app notices.
  expect(await runRecoveryJobs(page.request, me.userId)).toEqual([
    "email:account-recovery-notice",
    "notifications:account-recovery-approved",
  ]);
  const cancelLink =
    (
      await mail.latestTo(me.email, {
        subject: "Your Moz Rewards account is moving to a new email address",
      })
    ).text.match(/https?:\/\/\S+/)?.[0] ?? "";
  expect(cancelLink).toMatch(LINK);

  return {
    userId: me.userId,
    oldEmail: me.email,
    newEmail,
    owner: op,
    cancelLink,
    close: async () => {
      await support.context.close();
      await owner.context.close();
    },
  };
}

/** The request is cancelled and the account keeps its email (the owner's view of the customer page). */
async function expectStopped(owner: Page, userId: string, oldEmail: string): Promise<void> {
  await owner.goto(`/admin/customers/${userId}`);
  await expect(owner.getByTestId("customer-recovery")).toContainText("Cancelled", {
    timeout: SERVER_MS,
  });
  await expect(owner.getByTestId("recovery-cancel")).toHaveCount(0);
  await expect(owner.getByTestId("customer-profile")).toContainText(oldEmail);
  await expect(owner.getByTestId("customer-history")).toContainText("customer.recovery_cancel");
}

test.describe("[P2-13] account recovery with two admins", () => {
  test("support opens → the new address confirms → the owner approves with a step-up → Me shows the notice → the customer stops it", async ({
    page,
    browser,
    baseURL,
    mail,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(180_000);
    const r = await recoverToApproved(page, browser, baseURL ?? "", mail, signInAs);

    await page.goto("/me");
    const notice = page.getByTestId("me-recovery-notice");
    await expect(notice).toContainText("Your login email is changing", { timeout: SERVER_MS });
    // The new address masked, never in full.
    await expect(notice).not.toContainText(r.newEmail);
    await expect(notice).toContainText("@");
    await shootWidths(page, shoot, "me-recovery-notice");

    // "Stop the change" refreshes Me; a reload that cuts that RSC fetch short makes WebKit log "Load failed"
    // (KI-52), so wait for the refresh (not a nav-link prefetch) to start and for every RSC fetch to finish.
    const rscOpen = new Set<Request>();
    let refreshes = 0;
    page.on("request", (req) => {
      if (!req.url().includes("_rsc=")) return;
      rscOpen.add(req);
      if (!req.headers()["next-router-prefetch"]) refreshes += 1;
    });
    page.on("requestfinished", (req) => rscOpen.delete(req));
    page.on("requestfailed", (req) => rscOpen.delete(req));
    await page.getByTestId("me-recovery-cancel").click();
    await expect(page.getByTestId("me-recovery-stopped")).toBeVisible({ timeout: SERVER_MS });
    await expect.poll(() => refreshes > 0 && rscOpen.size === 0, { timeout: 15_000 }).toBe(true);
    // The refresh no longer has a pending recovery; the confirmation stays anyway (it used to vanish with the
    // notice, so a slow assertion missed it: KI-319).
    await expect(page.getByTestId("me-recovery-stopped")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("me-recovery-notice")).toHaveCount(0);
    await expectStopped(r.owner, r.userId, r.oldEmail);

    // The old address's link no longer stops anything.
    await openLink(page, r.cancelLink);
    await page.getByTestId("link-submit").click();
    await expect(page).toHaveURL(/\/account\/recovery\/cancel\?result=invalid$/, {
      timeout: SERVER_MS,
    });
    await r.close();
  });

  test("support opens → the new address confirms → the owner approves → the old address's emailed link stops it", async ({
    page,
    browser,
    baseURL,
    mail,
    signInAs,
  }) => {
    test.setTimeout(180_000);
    const r = await recoverToApproved(page, browser, baseURL ?? "", mail, signInAs);

    // The old mailbox (no session needed).
    const old = await newClientContext(browser, baseURL ?? "");
    const op = await old.newPage();
    await openLink(op, r.cancelLink);
    await expect(
      op.getByRole("heading", { level: 1, name: "Stop the email change" }),
    ).toBeVisible();
    await op.getByTestId("link-submit").click();
    await expect(op).toHaveURL(/\/account\/recovery\/cancel\?result=cancelled$/, {
      timeout: SERVER_MS,
    });
    // Used once: the same link again is refused.
    await openLink(op, r.cancelLink);
    await op.getByTestId("link-submit").click();
    await expect(op).toHaveURL(/\/account\/recovery\/cancel\?result=invalid$/, {
      timeout: SERVER_MS,
    });
    await old.close();

    await expectStopped(r.owner, r.userId, r.oldEmail);
    await page.goto("/me");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("me-recovery-notice")).toHaveCount(0);
    await r.close();
  });
});
