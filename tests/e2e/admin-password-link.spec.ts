import AxeBuilder from "@axe-core/playwright";
import { TOTP } from "otpauth";
import { retryOnReset } from "./support/route-fetch";
import { AXE_TAGS, expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { firstLink, latestEmailTo } from "../support/mailpit";
import type { Browser, Locator, Page } from "@playwright/test";

/**
 * P5-14 on the production build (docs/plans/fu-A-pwreset.md, step D): an admin owner's "Send password link", from a
 * shop's Team row and from the admin Team page. The person gets the mail, chooses a new password and still needs their
 * code; the admin sees how the link stands and never the link. Every refusal, limit and race:
 * tests/integration/password-link.test.ts; who may: tests/authz/password-link.authz.test.ts. Screenshots 320 and 1440
 * (.artifacts/screens/P5-14).
 */
const NEW_PASSWORD = "quiet-harbour-lantern-58";
type Mail = { firstLink: typeof firstLink; latestTo: typeof latestEmailTo };
type Shoot = (name: string, opts?: { fullPage?: boolean }) => Promise<string>;

/** A code counts once per 30 s step; the neighbouring steps are accepted too, so one test has three step-ups. */
const code = (secret: string | undefined, step: -1 | 0 | 1 = 0): string =>
  new TOTP({ secret: secret ?? "", digits: 6, period: 30 }).generate({
    timestamp: Date.now() + step * 30_000,
  });

async function shootWidths(page: Page, shoot: Shoot, name: string, fullPage = false) {
  // A reloaded page streams in behind its skeleton (KI-322).
  await expect(page.locator("h1").first()).toBeVisible();
  const before = page.viewportSize();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${name} at ${String(width)}`).toBeLessThanOrEqual(0);
    await shoot(`password-link-${name}-${String(width)}`, { fullPage });
  }
  if (before) await page.setViewportSize(before);
}

/** axe on an open dialog (the guard scans only the page a test ends on), once its animations are over. */
async function axeClean(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.effect?.getComputedTiming().iterations === Infinity ||
          (a.playState !== "running" && !a.pending),
      ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .exclude(".m-toast")
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
}

/** A refusal is read without scrolling, on the smallest phone too: the dialog is longer than its screen. */
async function inView(page: Page, refusal: Locator): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(refusal).toBeInViewport({ ratio: 1 });
  if (before) await page.setViewportSize(before);
}

/** The code, from the dialog's Continue on. */
async function stepUp(page: Page, digits: string): Promise<void> {
  await page.getByTestId("password-link-continue").click();
  await page.getByTestId("password-link-step-up-code").fill(digits);
  await page.getByTestId("password-link-step-up-confirm").click();
}

/** The worker's mail (E2E runs none), then its link. */
async function mailedLink(page: Page, mail: Mail, email: string): Promise<string> {
  const res = await page.request.post("/api/test/password-reset-mail", {
    data: { email },
    headers: testApiHeaders(),
  });
  expect(await res.json()).toEqual({ sent: 1 });
  const message = await mail.latestTo(email);
  expect(message.subject).toBe("Choose a new password for Moz Rewards");
  const link = mail.firstLink(message.text) ?? "";
  expect(link).toMatch(/\/staff\/reset-password#[A-Za-z0-9_-]{43}$/);
  return link;
}

/** On the person's own device: a new password, then a sign-in that still asks for the code. */
async function useLink(
  browser: Browser,
  baseURL: string,
  link: string,
  who: { email: string; totpSecret?: string | undefined },
  home: RegExp,
): Promise<void> {
  const theirs = await newClientContext(browser, baseURL);
  try {
    const p = await theirs.newPage();
    await p.goto(link);
    await p.getByLabel("New password").fill(NEW_PASSWORD);
    await p.getByLabel("Type it again").fill(NEW_PASSWORD);
    await p.getByRole("button", { name: "Save new password" }).click();
    await expect(p.getByTestId("password-changed-notice")).toBeVisible({ timeout: 15_000 });
    await p.getByLabel("Email").fill(who.email);
    await p.getByLabel("Password").fill(NEW_PASSWORD);
    await p.getByRole("button", { name: "Continue" }).click();
    const field = p.getByLabel("6-digit code from your authenticator app");
    await expect(field).toBeVisible({ timeout: 15_000 });
    await field.fill(code(who.totpSecret, 1));
    await p.getByRole("button", { name: "Verify" }).click();
    await expect(p).toHaveURL(home, { timeout: 15_000 });
  } finally {
    await theirs.close();
  }
}

test.describe("[P5-14] Send password link", () => {
  test("a shop's Team row: checked, confirmed, mailed, used; then their two-step can't be reset for 3 days", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
    mail,
  }) => {
    // Two devices, two step-ups, a mail, a sign-in and six rounds of screenshots (KI-10, KI-233).
    test.setTimeout(180_000);
    const owner = await signInAs("owner", { totp: true });
    const path = `/admin/shops/${owner.shopId ?? ""}`;
    await signInAs("admin_support");
    await page.goto(path);
    await expect(page.getByTestId("shop-staff-row")).toHaveCount(1);
    await expect(page.getByTestId("password-link")).toHaveCount(0);

    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto(path);
    await page.getByTestId("password-link").click();
    const dialog = page.getByRole("dialog", { name: /^Send .+ a password link\?$/ });
    const go = page.getByTestId("password-link-continue");
    await expect(dialog).toContainText("It works once, for 30 minutes");
    await expect(go).toBeDisabled();
    await expect(dialog.getByRole("radio")).toHaveCount(3);
    await shootWidths(page, shoot, "shop-dialog");
    await dialog.getByRole("radio", { name: "Rang the owner back" }).check();
    await expect(go).toBeEnabled();
    await axeClean(page);
    // Changing their mind keeps the answer and sends nothing.
    await go.click();
    const confirm = page.getByRole("dialog", { name: "Confirm it's you" });
    await expect(confirm).toContainText("a link to choose a new password");
    await shootWidths(page, shoot, "step-up");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(dialog.getByRole("radio", { name: "Rang the owner back" })).toBeChecked();
    await stepUp(page, code(admin.totpSecret));
    await expect(dialog).toHaveCount(0);
    const note = page.getByTestId("password-link-note");
    await expect(note).toHaveText("Password link on its way.");
    await shootWidths(page, shoot, "shop-sending", true);

    const link = await mailedLink(page, mail, owner.email);
    await page.reload();
    await expect(note).toHaveText(/^Password link sent\. It works until \d\d:\d\d, .+\.$/);
    expect(await page.content()).not.toContain(new URL(link).hash.slice(1));
    await shootWidths(page, shoot, "shop-sent", true);

    await useLink(browser, baseURL ?? "", link, owner, /\/dashboard$/);
    await page.reload();
    await expect(note).toHaveText("Password changed with an emailed link.");
    await expect(page.getByTestId("shop-staff-row")).toContainText("2FA on");

    // The other way round of the 3 days: said in the two-step dialog, and two-step stays on.
    await page.getByTestId("two-step-reset").click();
    await page.getByRole("radio", { name: "No", exact: true }).check();
    await page.getByRole("radio", { name: "Rang the owner back" }).check();
    await page.getByTestId("two-step-reset-continue").click();
    await page.getByTestId("two-step-reset-step-up-code").fill(code(admin.totpSecret, 1));
    await page.getByTestId("two-step-reset-step-up-confirm").click();
    const refused = page.getByTestId("two-step-reset-error");
    await expect(refused).toHaveText(
      "Their password was reset by email in the last 3 days, so their two-step can't be reset yet.",
    );
    await inView(page, refused);
    await shootWidths(page, shoot, "two-step-refused");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.getByTestId("shop-staff-row")).toContainText("2FA on");
  });

  test("the admin Team page: another admin gets one, not yourself; the row says how it stands", async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
    mail,
  }) => {
    test.setTimeout(180_000);
    const target = await signInAs("admin_support", { totp: true });
    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto("/admin/team");
    const row = (userId: string) =>
      page.locator(`[data-testid="team-member-row"][data-user-id="${userId}"]`);
    // The server's phone cards stay inert until React owns them (KI-321).
    // Opened by keyboard: every spec's admins are on this list, and WebKit can still be scrolling the page to a far row
    // when a click lands (KI-284). A key press doesn't wait for a live target as a click does, so wait here (KI-321).
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.hydrated === "true" &&
        !document.querySelector("[data-hydrating]"),
    );
    await row(admin.userId).getByTestId("team-manage-open").press("Enter");
    await expect(page.getByTestId("team-manage-self")).toBeVisible();
    await expect(page.getByTestId("team-password-link-open")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("team-manage-self")).toHaveCount(0);

    await row(target.userId).getByTestId("team-manage-open").press("Enter");
    const open = page.getByTestId("team-password-link-open");
    await expect(open).toBeVisible();
    await shootWidths(page, shoot, "team-manage");
    await axeClean(page);
    await open.click();
    const dialog = page.getByRole("dialog", { name: /^Send .+ a password link\?$/ });
    await expect(dialog.getByRole("radio")).toHaveCount(2);
    await expect(dialog).not.toContainText("They can do this themselves");
    await shootWidths(page, shoot, "team-dialog");
    await dialog.getByRole("radio", { name: "Another contact we already knew" }).check();
    await stepUp(page, code(admin.totpSecret));
    await expect(dialog).toHaveCount(0);
    const note = row(target.userId).getByTestId("team-password-link");
    await expect(note).toHaveText("Password link on its way.");

    const link = await mailedLink(page, mail, target.email);
    await page.reload();
    await expect(note).toHaveText(/^Password link sent\. It works until \d\d:\d\d, .+\.$/);
    const size = page.viewportSize();
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      // Cards on a phone, a table on a desktop: the row is another element once the width's own layout is in.
      const cards = page.getByRole("list", { name: "Admin team" });
      if (width === 1440) await expect(cards).toHaveCount(0);
      else await expect(cards).toBeVisible();
      await note.scrollIntoViewIfNeeded();
      await shoot(`password-link-team-sent-${String(width)}`, { fullPage: false });
    }
    if (size) await page.setViewportSize(size);

    await useLink(browser, baseURL ?? "", link, target, /\/admin$/);
    await page.reload();
    await expect(note).toHaveText("Password changed with an emailed link.");
    await expect(row(target.userId).getByTestId("team-member-2fa")).toHaveText("On");
  });

  test("refused: no two-step, busy, too many: each said in the dialog, with the answer kept", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(180_000); // three step-ups and five rounds of screenshots
    const owner = await signInAs("owner");
    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto(`/admin/shops/${owner.shopId ?? ""}`);
    await expect(page.getByTestId("shop-staff-row")).toContainText("2FA off");
    await page.getByTestId("password-link").click();
    const kept = page.getByRole("radio", { name: "Met in person" });
    await kept.check();
    // The previous step's code stops counting when the next step starts, and a slow WebKit takes seconds to send it:
    // use it early in a step only.
    await expect.poll(() => Date.now() % 30_000, { timeout: 31_000 }).toBeLessThan(10_000);
    await stepUp(page, code(admin.totpSecret, -1));
    const error = page.getByTestId("password-link-error");
    const NO_FACTOR =
      "They haven't set up two-step verification, so they can't have a password link.";
    await expect(error).toHaveText(NO_FACTOR);
    await expect(kept).toBeChecked();
    await inView(page, error);
    await shootWidths(page, shoot, "refused-no-two-step");
    await axeClean(page);

    // The step-up wasn't spent. How the other answers look: the server's own words for them, put into its answer
    // (made for real in tests/integration/password-link.test.ts).
    const words = [
      ["busy", "Something else changed at the same moment, so nothing was sent. Please try again."],
      ["limited", "Too many attempts. Please try again in 42 minutes."],
    ] as const;
    for (const [i, [name, message]] of words.entries()) {
      await page.route("**/admin/shops/*", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        const res = await route.fetch();
        await route.fulfill({
          response: res,
          body: (await res.text()).replace(NO_FACTOR, message),
        });
      });
      await stepUp(page, code(admin.totpSecret, i === 0 ? 0 : 1));
      await expect(error).toHaveText(message);
      await inView(page, error);
      await shootWidths(page, shoot, `refused-${name}`);
      await page.unroute("**/admin/shops/*");
    }
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.getByTestId("password-link-note")).toHaveCount(0);
  });

  test("refused: someone whose two-step was reset in the last 3 days", async ({
    page,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(120_000);
    const owner = await signInAs("owner", { totp: true });
    // Deletes the same rows however often it is sent, so a reset idle socket is tried again (KI-112).
    const forget = async () => {
      const res = await retryOnReset(() =>
        page.request.post("/api/test/staff-reset-forget", {
          data: { email: owner.email },
          headers: testApiHeaders(),
        }),
      );
      expect(res.status()).toBe(200);
    };
    await forget(); // the platform's 20 two-step resets a day, which every spec shares
    const admin = await signInAs("admin_owner", { totp: true });
    await page.goto(`/admin/shops/${owner.shopId ?? ""}`);
    await page.getByTestId("two-step-reset").click();
    await page.getByRole("radio", { name: "No", exact: true }).check();
    await page.getByRole("radio", { name: "Met in person" }).check();
    await page.getByTestId("two-step-reset-continue").click();
    await page.getByTestId("two-step-reset-step-up-code").fill(code(admin.totpSecret));
    await page.getByTestId("two-step-reset-step-up-confirm").click();
    await expect(page.getByTestId("two-step-link")).toHaveText(
      "Two-step was reset. The link is on its way.",
    );
    await page.getByTestId("password-link").click();
    await page.getByRole("radio", { name: "Met in person" }).check();
    await stepUp(page, code(admin.totpSecret, 1));
    const error = page.getByTestId("password-link-error");
    await expect(error).toHaveText(
      "Their two-step was reset in the last 3 days, so they can't have a password link yet.",
    );
    await inView(page, error);
    await shootWidths(page, shoot, "refused-two-step-recent");
    await forget();
  });

  test("someone who owns another shop: neither button here, and the row says where they are", async ({
    page,
    signInAs,
    shoot,
  }) => {
    const both = await signInAs("owner", { totp: true, extraShops: 1 });
    await signInAs("admin_owner", { totp: true });
    await page.goto(`/admin/shops/${both.extraShopIds[0] ?? ""}`);
    await expect(page.getByTestId("two-step-link")).toHaveText(
      "Owns another shop. Send a password link or reset their two-step from that shop's page.",
    );
    await expect(page.getByTestId("password-link")).toHaveCount(0);
    await expect(page.getByTestId("two-step-reset")).toHaveCount(0);
    await shootWidths(page, shoot, "owner-elsewhere", true);
    await page.goto(`/admin/shops/${both.shopId ?? ""}`);
    await expect(page.getByTestId("password-link")).toBeVisible();
    await expect(page.getByTestId("two-step-reset")).toBeVisible();
  });
});
