import { TOTP } from "otpauth";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";

// P2-04 on the production build: the owner invites a new team member from the Staff page; the invite email (Mailpit)
// opens the invite page, which drops the token from the address bar; the invitee sets a password, turns on two-step
// verification under the invite, joins, signs in with password + code and makes their first approval. Deactivating
// a member signs them out on their next request. Screenshots at 320, 390 and 1440 (.artifacts/screens/P2-04).

test.use({ realtime: true });

const NAME = "Aisha Khan"; // makeCustomerProfile's default name
const PASSWORD = "a-strong-staff-password-2026";

async function session(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ userId: string }> {
  const res = await request.post("/api/test/session", { data, headers: testApiHeaders() });
  expect(res.status(), "test session").toBe(200);
  return (await res.json()) as { userId: string };
}

async function seedShop(request: APIRequestContext, userId: string): Promise<{ shopId: string }> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      programme: "sample",
      memberUserId: userId,
      member: { purchaseCount: 2, progressGold: 200, lastVisitDaysAgo: 3 },
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string };
}

async function device(
  browser: Browser,
  baseURL: string,
  data: Record<string, unknown>,
): Promise<{ context: BrowserContext; page: Page; userId: string }> {
  const context = await newClientContext(browser, baseURL);
  const { userId } = await session(context.request, data);
  return { context, page: await context.newPage(), userId };
}

/**
 * The `shoot` fixture captures the test's own page; the invitee's screens live on a second device, so they are
 * saved here under the same name scheme (.artifacts/screens/P2-04/<name>--<project>.png).
 */
async function shootOn(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: `.artifacts/screens/P2-04/${name}--${test.info().project.name}.png`,
    fullPage: true,
    animations: "disabled",
    caret: "initial",
  });
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("[P2-04] invite → accept → TOTP enrol → first approval", async ({
  page,
  browser,
  baseURL,
  signInAs,
  mail,
  shoot,
}) => {
  // Three devices and two full sign-ins: Linux WebKit needs the room (KI-10).
  test.setTimeout(150_000);
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  const invitee = await newClientContext(browser, baseURL ?? "");
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    await signInAs("owner", { shopId });

    await page.goto("/dashboard/staff");
    await expect(page.getByRole("heading", { level: 1, name: "Staff" })).toBeVisible();
    await expect(page.getByTestId("staff-member")).toHaveCount(1);
    // A long address (~76 characters): the invite page must wrap it at 320 (P2-A close QA MAJOR 2).
    const email = uniqueEmail("e2einviteewithaverylongaddressfromthetill");
    await page.getByTestId("staff-invite-open").click();
    const dialog = page.getByTestId("staff-invite-dialog");
    await dialog.getByTestId("staff-invite-email").fill(email);
    await dialog.getByTestId("staff-invite-limit").fill("300");
    await shoot("staff-invite-dialog", { fullPage: false });
    await page.getByTestId("staff-invite-send").click();
    // The invite's round trip (token, row, mail) under parallel workers, like the approval below: 15 s.
    await expect(page.getByTestId("staff-invite-row")).toContainText(email, { timeout: 15_000 });

    const message = await mail.latestTo(email);
    expect(message.subject).toBe("You're invited to join Brew & Bloom Café on Moz Rewards");
    const link = mail.firstLink(message.text);
    expect(link, "invite link").toMatch(/\/staff\/invite\?token=[A-Za-z0-9_-]{43}$/);

    const p = await invitee.newPage();
    await p.goto(link ?? "");
    // The token leaves the address bar once the page holds it in its cookie.
    await expect(p).toHaveURL(/\/staff\/invite$/);
    await expect(p.getByTestId("invite-intro")).toContainText("Brew & Bloom Café");
    const size = p.viewportSize();
    await p.setViewportSize({ width: 320, height: 720 });
    await expect(p.getByTestId("invite-intro")).toContainText(email);
    await noHorizontalScroll(p);
    if (size) await p.setViewportSize(size);
    await p.getByLabel("Your name").fill("Nia Barista");
    await p.getByLabel("Choose a password").fill(PASSWORD);
    await p.getByLabel("Type it again").fill(PASSWORD);
    await shootOn(p, "staff-invite-account");
    await p.getByRole("button", { name: "Continue" }).click();

    // Continue hashes the password, then signs in (KI-143: 15 s under a loaded run).
    await expect(p.getByTestId("invite-enrol")).toBeVisible({ timeout: 15_000 });
    await p.getByLabel("Confirm your password").fill(PASSWORD);
    await p.getByRole("button", { name: "Set up two-step verification" }).click();
    await expect(p.getByAltText("QR code for your authenticator app")).toBeVisible();
    await shootOn(p, "staff-invite-enrol");
    await p.getByText("Can't scan? Enter this key").click();
    const secret = (await p.locator("details code").innerText()).trim();
    const totp = new TOTP({ secret, digits: 6, period: 30 });
    await p.getByLabel("6-digit code").fill(totp.generate());
    await p.getByRole("button", { name: "Turn on two-step verification" }).click();

    // Joining ended the enrolment session: sign in with the password and the next period's code.
    await expect(p).toHaveURL(/\/staff\/sign-in\?joined=1/);
    await expect(p.getByTestId("joined-notice")).toBeVisible();
    await p.getByLabel("Email").fill(email);
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Continue" }).click();
    await p
      .getByLabel("6-digit code from your authenticator app")
      .fill(totp.generate({ timestamp: Date.now() + 30_000 }));
    await p.getByRole("button", { name: "Verify" }).click();
    await expect(p).toHaveURL(/\/dashboard$/);

    // The owner's Staff page lists the new member with the limit the invite set.
    await page.reload();
    const row = page.getByTestId("staff-member").filter({ hasText: email });
    await expect(row).toContainText("Up to 300 gold per award");
    await expect(page.getByTestId("staff-invites")).toHaveCount(0);

    // First approval.
    await member.page.goto(`/shops/${shopId}`);
    await expect(member.page.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");
    await member.page.getByTestId("request-points").click();
    await expect(member.page.getByTestId("request-pending")).toBeVisible();
    await p.goto("/dashboard/requests");
    const request = p.getByTestId("request-row");
    await expect(request).toHaveCount(1);
    await request.getByRole("button", { name: `Approve ${NAME}` }).click();
    await p.getByTestId("approve-form").getByTestId("approve-submit").click();
    await expect(p.getByTestId("approve-printed")).toBeVisible({ timeout: 15_000 });
  } finally {
    await invitee.close();
    await member.context.close();
  }
});

test("[P2-04] C-119 phone permission on and off; deactivating a member signs them out on their next request; Staff page at 320, 390 and 1440", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const customer = await device(browser, baseURL ?? "", { role: "customer" });
  const { shopId } = await seedShop(page.request, customer.userId);
  await customer.context.close();
  const staff = await device(browser, baseURL ?? "", { role: "staff", shopId });
  try {
    await staff.page.goto("/dashboard/requests");
    await expect(staff.page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();

    const owner = await signInAs("owner", { shopId, totp: true });
    await page.goto("/dashboard/staff");
    const members = page.getByTestId("staff-member");
    await expect(members).toHaveCount(2);
    const before = page.viewportSize();
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await noHorizontalScroll(page);
      await shoot(`staff-page-${String(width)}`);
    }
    // Back to the project's own size (KI-233): left at 1440 on iphone14 (DPR 3), Linux WebKit's CPU compositor
    // draws 4320×2700 px a frame, so frames stop coming and a click never sees its target stable.
    if (before) await page.setViewportSize(before);
    const target = members.filter({ hasNot: page.getByText("(you)") });

    // C-119: the owner turns "can see phone numbers" on (with a new limit), it survives a reload, then off again.
    const limits = target.getByTestId("staff-member-limits");
    await expect(limits).toContainText("Can't see phone numbers");
    const reveal = page.getByRole("switch", { name: "Can see customers' phone numbers" });
    await target.getByTestId("staff-edit").click();
    await page.getByTestId("staff-edit-limit").fill("250");
    await reveal.click();
    await expect(reveal).toHaveAttribute("aria-checked", "true");
    // P5-14: turning it on needs the owner's fresh code; Save waits for it.
    await expect(page.getByTestId("staff-edit-save")).toBeDisabled();
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
    await page.getByTestId("staff-edit-code").fill(totp.generate());
    await noHorizontalScroll(page);
    await shoot("staff-edit-reveal-code", { fullPage: false });
    await page.getByTestId("staff-edit-save").click();
    await expect(limits).toHaveText(
      "Up to 250 gold per award · Can see phone numbers · Can't manage offers",
    );
    await page.reload();
    await expect(limits).toHaveText(
      "Up to 250 gold per award · Can see phone numbers · Can't manage offers",
    );
    await target.getByTestId("staff-edit").click();
    await expect(reveal).toHaveAttribute("aria-checked", "true");
    await reveal.click();
    await expect(page.getByTestId("staff-edit-code")).toHaveCount(0);
    await page.getByTestId("staff-edit-save").click();
    await expect(limits).toHaveText(
      "Up to 250 gold per award · Can't see phone numbers · Can't manage offers",
    );

    await target.getByTestId("staff-deactivate").click();
    await page.getByTestId("staff-confirm").click();
    await expect(page.getByTestId("staff-inactive")).toHaveCount(1);
    await expect(members).toHaveCount(1);

    // Their very next request: no session any more, so the dashboard sends them to sign in. A fresh tab makes
    // it: the open one's realtime stream also sees the signed-out session and navigates to sign in by itself
    // (use-realtime), which interrupts a goto there (KI-233).
    const next = await staff.context.newPage();
    await next.goto("/dashboard/requests");
    await expect(next).toHaveURL(/\/staff\/sign-in/);
  } finally {
    await staff.context.close();
  }
});

test("[P5-14] an invite that lets staff see phone numbers waits for the owner's code, and so does sending it again", async ({
  page,
  signInAs,
  shoot,
}) => {
  const seeded = await signInAs("customer");
  const { shopId } = await seedShop(page.request, seeded.userId);
  const owner = await signInAs("owner", { shopId, totp: true });
  await page.goto("/dashboard/staff");
  const email = uniqueEmail("e2ephoneinvitee");
  await page.getByTestId("staff-invite-open").click();
  await page.getByTestId("staff-invite-email").fill(email);
  const send = page.getByTestId("staff-invite-send");
  await expect(send).toBeEnabled();
  await page.getByRole("switch", { name: "Can see customers' phone numbers" }).click();
  await expect(page.getByTestId("staff-invite-code")).toBeVisible();
  await expect(send).toBeDisabled();
  const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
  await page.getByTestId("staff-invite-code").fill(totp.generate());
  await expect(send).toBeEnabled();
  await noHorizontalScroll(page);
  await shoot("staff-invite-reveal-code", { fullPage: false });
  await send.click();
  const row = page.getByTestId("staff-invite-row");
  await expect(row).toContainText(email, { timeout: 15_000 });
  await row.getByTestId("staff-invite-resend").click();
  await expect(page.getByTestId("staff-code-dialog")).toBeVisible();
  await expect(page.getByTestId("staff-code-confirm")).toBeDisabled();
});

test("[P2-04] an unknown or used invite link says so and offers a way out", async ({
  page,
  shoot,
}) => {
  await page.goto(`/staff/invite?token=${"A".repeat(43)}`);
  await expect(page.getByTestId("invite-closed")).toBeVisible();
  await expect(page).toHaveURL(/\/staff\/invite$/);
  await shoot("staff-invite-closed");
});
