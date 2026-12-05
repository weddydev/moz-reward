import { TOTP } from "otpauth";
import { expect, newClientContext, test, testApiHeaders, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-15 on the production build (plan docs/phases/P2-15-plan.md §2, §10, §11 E2E): the admin owner's Team page.
 * Step B2: the owner sees themself marked "You" with their second factor, invites a support admin (the change is
 * sent first, then "Confirm it's you" for that exact invite; a wrong code is refused), the invite shows as queued
 * and open, and is revoked without a code. Screenshots 320 and 1440 (.artifacts/screens/P2-15). Step F adds the
 * invitee's journey (mailed link → password → TOTP enrolment under the invite, C-123 → staff sign-in → /admin with
 * support's console) and the audit row it left. The last-owner refusal is proven in integration only (two connections
 * at READ COMMITTED and REPEATABLE READ, a direct UPDATE): the shared E2E database always holds other admin owners
 * (DECISIONS "P2-15 E2E: last-owner refusal in integration"). Every server-side refusal, cascade and audit row:
 * tests/integration/admin-team.test.ts; who may do what: tests/authz/admin-team.authz.test.ts.
 */

const PASSWORD = "a-strong-admin-password-2026";

/** The invitee's screens live on a second device: saved under the `shoot` scheme (.artifacts/screens/P2-15). */
async function shootOn(p: Page, name: string): Promise<void> {
  await p.screenshot({
    path: `.artifacts/screens/P2-15/${name}--${test.info().project.name}.png`,
    fullPage: true,
    animations: "disabled",
    caret: "initial",
  });
}

const isPhone = (): boolean => ["pixel7", "iphone14"].includes(test.info().project.name);

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("[P2-15] admin Team page", () => {
  test("the owner invites a support admin behind a step-up, sees it queued, and revokes it", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
    const email = uniqueEmail("e2e-team-invite");

    await page.goto("/admin/team");
    await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
    const self = page
      .getByTestId("team-member-row")
      .filter({ has: page.getByText("You", { exact: true }) });
    await expect(self).toHaveCount(1);
    await expect(self.getByTestId("team-member-role")).toHaveText("Owner");
    await expect(self.getByTestId("team-member-2fa")).toHaveText("On");

    // Invite: sent once as typed, then the code for that exact invite (a wrong one is refused).
    await page.getByTestId("team-invite-open").click();
    await page.getByTestId("team-invite-email").fill(email);
    await page.getByTestId("team-invite-role").selectOption("support");
    await page.getByTestId("team-invite-confirm").click();
    const stepUp = page.getByRole("dialog", { name: "Confirm it's you" });
    await expect(stepUp).toContainText(`Inviting ${email} as Support`);
    const code = page.getByTestId("team-step-up-code");
    await code.fill(totp.generate() === "000000" ? "111111" : "000000");
    await page.getByTestId("team-step-up-confirm").click();
    await expect(stepUp).toContainText("That code didn't work.");
    await code.fill(totp.generate());
    await page.getByTestId("team-step-up-confirm").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText(`Invite queued for ${email}. It goes out in a moment.`),
    ).toBeVisible();
    const invite = page.getByTestId("team-invite-row").filter({ hasText: email });
    await expect(invite).toHaveCount(1);
    await expect(invite.getByTestId("team-invite-status")).toContainText("Expires");

    // The same address again: refused on its field before any code is asked for.
    await page.getByTestId("team-invite-open").click();
    await page.getByTestId("team-invite-email").fill(email);
    await page.getByTestId("team-invite-confirm").click();
    await expect(page.getByRole("dialog", { name: "Invite an admin" })).toContainText(
      "They already have an invite waiting.",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Invite an admin" })).toHaveCount(0);

    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.evaluate(() => {
        window.scrollTo(0, 0);
      });
      // The table on a desktop, a list on a phone: wait for the layout that width gets before the shot.
      const list = page.getByRole("list", { name: "Admin team" });
      if (width === 1440) await expect(list).toHaveCount(0);
      else await expect(list).toBeVisible();
      await expect(invite).toBeVisible();
      await noHorizontalScroll(page);
      await shoot(`team-${String(width)}`, { fullPage: true });
    }

    // Manage your own row: no second-factor reset offered for yourself.
    await self.getByTestId("team-manage-open").click();
    await expect(page.getByTestId("team-manage-self")).toBeVisible();
    await expect(page.getByTestId("team-reset")).toHaveCount(0);
    await shoot("team-manage-self", { fullPage: false });
    await page.keyboard.press("Escape");

    // Revoke needs no code.
    await invite.getByTestId("team-invite-revoke").click();
    await page.getByTestId("team-revoke-confirm").click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText(`The invite for ${email} was revoked.`),
    ).toBeVisible();
    await expect(invite).toHaveCount(0);
  });

  test("an invited support admin joins through the mailed link, enrols TOTP under the invite and lands on /admin", async ({
    page,
    browser,
    baseURL,
    signInAs,
    mail,
  }) => {
    // Two devices, an invite with a step-up, enrolment and a full sign-in: Linux WebKit needs the room (KI-10).
    test.setTimeout(150_000);
    const owner = await signInAs("admin_owner", { totp: true });
    const totp = new TOTP({ secret: owner.totpSecret ?? "", digits: 6, period: 30 });
    const email = uniqueEmail("e2e-admin-invitee");

    await page.goto("/admin/team");
    await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
    await page.getByTestId("team-invite-open").click();
    await page.getByTestId("team-invite-email").fill(email);
    await page.getByTestId("team-invite-role").selectOption("support");
    await page.getByTestId("team-invite-confirm").click();
    await page.getByTestId("team-step-up-code").fill(totp.generate());
    await page.getByTestId("team-step-up-confirm").click();
    await expect(page.getByTestId("team-invite-row").filter({ hasText: email })).toHaveCount(1);

    // The worker's `email:admin-invite` (E2E runs none): a fresh token, then the mail.
    const sent = await page.request.post("/api/test/admin-invite-mail", {
      data: { email },
      headers: testApiHeaders(),
    });
    expect(sent.status()).toBe(200);
    expect(((await sent.json()) as { sent: number }).sent).toBe(1);
    const message = await mail.latestTo(email);
    expect(message.subject).toBe("You're invited to the Moz Rewards admin team");
    const link = mail.firstLink(message.text);
    expect(link, "invite link").toMatch(/\/staff\/invite\?token=[A-Za-z0-9_-]{43}$/);

    const invitee = await newClientContext(browser, baseURL ?? "");
    try {
      const p = await invitee.newPage();
      await p.goto(link ?? "");
      // The token leaves the address bar once the page holds it in its cookie.
      await expect(p).toHaveURL(/\/staff\/invite$/);
      const intro = p.getByTestId("invite-intro");
      await expect(intro).toContainText("Moz Rewards admin team");
      await expect(intro).toContainText("Support");
      await expect(intro).toContainText(email);
      const size = p.viewportSize();
      for (const width of [320, 390, 1440]) {
        await p.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
        await expect(intro).toBeVisible();
        await noHorizontalScroll(p);
        await shootOn(p, `admin-invite-${String(width)}`);
      }
      if (size) await p.setViewportSize(size);

      await p.getByLabel("Your name").fill("Rae Support");
      await p.getByLabel("Choose a password").fill(PASSWORD);
      await p.getByLabel("Type it again").fill(PASSWORD);
      await p.getByRole("button", { name: "Continue" }).click();

      // C-123: no factor yet, so two-step verification is set up under this invite (KI-143: 15 s when loaded).
      await expect(p.getByTestId("invite-enrol")).toBeVisible({ timeout: 15_000 });
      await p.getByLabel("Confirm your password").fill(PASSWORD);
      await p.getByRole("button", { name: "Set up two-step verification" }).click();
      await expect(p.getByAltText("QR code for your authenticator app")).toBeVisible();
      await shootOn(p, "admin-invite-enrol");
      await p.getByText("Can't scan? Enter this key").click();
      const secret = (await p.locator("details code").innerText()).trim();
      const mine = new TOTP({ secret, digits: 6, period: 30 });
      await p.getByLabel("6-digit code").fill(mine.generate());
      await p.getByRole("button", { name: "Turn on two-step verification" }).click();

      // Joining ended the enrolment session: sign in with the password and the next period's code, back to /admin.
      await expect(p).toHaveURL(/\/staff\/sign-in\?joined=1&returnTo=%2Fadmin$/);
      await expect(p.getByTestId("joined-notice")).toBeVisible();
      await p.getByLabel("Email").fill(email);
      await p.getByLabel("Password").fill(PASSWORD);
      await p.getByRole("button", { name: "Continue" }).click();
      await p
        .getByLabel("6-digit code from your authenticator app")
        .fill(mine.generate({ timestamp: Date.now() + 30_000 }));
      await p.getByRole("button", { name: "Verify" }).click();
      await expect(p).toHaveURL(/\/admin$/);
      await expect(p.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
      if (isPhone()) {
        await expect(p.locator('[data-portal-nav="bottom"]')).toBeVisible();
      } else {
        await expect(p.locator('[data-portal-nav="side"]')).toContainText("Admin · Support");
      }
      // Support has no Team page.
      const denied = await p.goto("/admin/team");
      expect(denied?.status()).toBe(403);
    } finally {
      await invitee.close();
    }

    // The owner's Team page lists the new member; the open invite is gone.
    await page.reload();
    const member = page.getByTestId("team-member-row").filter({ hasText: email });
    await expect(member.getByTestId("team-member-role")).toHaveText("Support");
    await expect(member.getByTestId("team-member-2fa")).toHaveText("On");
    await expect(page.getByTestId("team-invite-row").filter({ hasText: email })).toHaveCount(0);

    // The audit log finds the invite by its actor and action.
    await page.goto(`/admin/audit?actorId=${owner.userId}&action=admin.invite`);
    // A table row from lg, a card below it (P2-C close D2): the test id is on both. The server sends the cards at
    // every width; they stay inert until hydrated, so the click waits for the live layout (KI-321).
    const rows = page.locator('[data-testid="audit-row"][data-action="admin.invite"]');
    await expect(rows).toHaveCount(1);
    await rows.first().click();
    await expect(page.getByRole("dialog", { name: "Admin invited" })).toBeVisible();
  });
});
