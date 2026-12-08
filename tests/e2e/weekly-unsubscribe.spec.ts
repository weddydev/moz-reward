import { emailHeaders, latestEmailTo } from "../support/mailpit";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * Weekly owner email one-click unsubscribe on the production build (plan `docs/plans/weekly-unsubscribe.md`,
 * criterion 4): the weekly email in Mailpit carries the RFC 8058 headers and a footer link; the link opens the confirm
 * page signed out (shop name only, no sign-in), the button stops the email, and the owner's Settings shows the toggle
 * off. The provider's one-click POST answers 200 with an empty body, and an expired link shows the generic message.
 * Every refusal and race: tests/integration/weekly-unsubscribe.test.ts. Screens (.artifacts/screens) at 320, 390, 1440.
 */

const COPY = {
  title: "Stop the weekly email",
  done: "Done. Turn it back on any time in Settings.",
  invalid: "This link no longer works. Sign in and use Settings.",
  alreadyStopped: (shop: string) =>
    `The Monday summary email for ${shop} is already off. Turn it back on any time in Settings.`,
};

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
  // Linux WebKit can go seconds without a frame after a load (KI-10): the first visible wait gets 15 s.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
  const before = page.viewportSize();
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await noHorizontalScroll(page);
    await shoot(`${name}-${String(width)}`, { fullPage: true });
  }
  if (before) await page.setViewportSize(before);
}

test.describe("[P3-12] weekly email one-click unsubscribe", () => {
  test("headers + footer link → confirm page (signed out) → Done → Settings shows it off; expired link is generic", async ({
    page,
    browser,
    baseURL,
    shoot,
  }) => {
    test.slow();
    // The owner signs in on a second browser (for Settings); the link is opened signed out on `page`.
    const ownerContext = await newClientContext(browser, baseURL ?? "");
    try {
      const session = await ownerContext.request.post("/api/test/session", {
        data: { role: "owner" },
        headers: testApiHeaders(),
      });
      expect(session.status()).toBe(200);
      const owner = (await session.json()) as { email: string; shopId: string };

      const sent = await page.request.post("/api/test/weekly-owner-email", {
        data: { shopId: owner.shopId },
        headers: testApiHeaders(),
      });
      expect(sent.status()).toBe(200);
      const { expiredToken } = (await sent.json()) as { sent: number; expiredToken: string };

      // The mail: both RFC 8058 headers, and a footer link to the confirm page.
      const mail = await latestEmailTo(owner.email, { subject: "your week on Moz Rewards" });
      const shopName = mail.subject.replace(/: your week on Moz Rewards$/, "");
      const headers = await emailHeaders(mail.id);
      expect(headers["List-Unsubscribe-Post"]).toEqual(["List-Unsubscribe=One-Click"]);
      const listUnsubscribe = headers["List-Unsubscribe"]?.[0] ?? "";
      expect(listUnsubscribe).toMatch(
        /^<https?:\/\/[^>\s]+\/api\/email\/weekly-unsubscribe\?token=v1\.[A-Za-z0-9._-]+>$/,
      );
      const footer = /href="([^"]*\/email\/weekly-unsubscribe\?token=[^"]+)"/.exec(mail.html)?.[1];
      expect(footer, "footer unsubscribe link").toBeTruthy();
      const link = new URL((footer ?? "").replaceAll("&amp;", "&"));

      // The confirm page, signed out: the shop's name, a button; never stored, no Referer, not indexed.
      const res = await page.goto(`${link.pathname}${link.search}`);
      expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
      expect(res?.headers()["cache-control"]).toBe("private, no-store");
      expect(res?.headers()["x-robots-tag"]).toBe("noindex");
      await expect(page.getByRole("heading", { level: 1, name: COPY.title })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("unsubscribe-intro")).toContainText(shopName);
      await expect(page.getByTestId("auth-card")).not.toContainText(owner.email);
      await shootWidths(page, shoot, "weekly-unsubscribe-confirm");

      await page.getByRole("button", { name: COPY.title }).click();
      const result = page.getByTestId("unsubscribe-result");
      await expect(result).toHaveAttribute("data-result", "done");
      await expect(result).toHaveText(COPY.done);
      // P3-D close D4: the answer replaces the question (the intro isn't left above "Done").
      await expect(page.getByTestId("unsubscribe-intro")).toHaveCount(0);
      await expect(page.getByTestId("auth-card")).not.toContainText(shopName);
      await shootWidths(page, shoot, "weekly-unsubscribe-done");

      // QA Q6: reloading the page after Done says it is already off, never asks again.
      await page.reload();
      const already = page.getByTestId("unsubscribe-result");
      await expect(already).toHaveAttribute("data-result", "stopped", { timeout: 15_000 });
      await expect(already).toHaveText(COPY.alreadyStopped(shopName));
      await expect(page.getByRole("button", { name: COPY.title })).toHaveCount(0);

      // The owner's Settings: the weekly email is off.
      const settings = await ownerContext.newPage();
      await settings.goto("/dashboard/settings");
      await expect(settings.getByRole("switch", { name: "Weekly email" })).toHaveAttribute(
        "aria-checked",
        "false",
        { timeout: 15_000 },
      );

      // The mailbox provider's one-click POST (already off): 200, empty, never a redirect.
      const oneClick = new URL(listUnsubscribe.slice(1, -1));
      const posted = await page.request.post(`${oneClick.pathname}${oneClick.search}`, {
        form: { "List-Unsubscribe": "One-Click" },
        maxRedirects: 0,
      });
      expect(posted.status()).toBe(200);
      expect(await posted.text()).toBe("");

      // An expired link: one generic message, no button.
      await page.goto(`/email/weekly-unsubscribe?token=${expiredToken}`);
      await expect(page.getByTestId("link-missing")).toContainText(COPY.invalid, {
        timeout: 15_000,
      });
      await expect(page.getByRole("button", { name: COPY.title })).toHaveCount(0);
      await shootWidths(page, shoot, "weekly-unsubscribe-expired");
    } finally {
      await ownerContext.close();
    }
  });
});
