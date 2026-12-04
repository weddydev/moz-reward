import { TOTP } from "otpauth";
import { expect, test, uniqueEmail } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P2-15 on the production build (plan docs/phases/P2-15-plan.md §2, §10, §11 E2E): the admin owner's Team page.
 * Step B2: the owner sees themself marked "You" with their second factor, invites a support admin (the change is
 * sent first, then "Confirm it's you" for that exact invite; a wrong code is refused), the invite shows as queued
 * and open, and is revoked without a code. Screenshots 320 and 1440 (.artifacts/screens/P2-15). Step F adds the
 * invitee's journey (link → password → enrolment → /admin) and the last-owner refusal. Every server-side refusal,
 * cascade and audit row: tests/integration/admin-team.test.ts; who may do what: tests/authz/admin-team.authz.test.ts.
 */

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
});
