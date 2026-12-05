import { expect, newClientContext, test, testApiHeaders } from "./support/test";

/** P3-03 on the production build: a low private rating reaches the shop's team. */
test.use({ realtime: true });
const SERVER_MS = 15_000;

test("[P3-03] 1 star badges Feedback on the owner's open dashboard; opening the page clears it", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const post = async (path: string, data: Record<string, unknown>, request = page.request) => {
    const res = await request.post(`/api/test/${path}`, { data, headers: testApiHeaders() });
    expect(res.status(), path).toBe(200);
    return (await res.json()) as { userId: string; shopId: string; shopCode: string };
  };
  const context = await newClientContext(browser, baseURL ?? "");
  try {
    const member = await context.newPage();
    const { userId } = await post("session", { role: "customer", profile: true }, context.request);
    const { shopId, shopCode } = await post("shop", {
      status: "active",
      name: "Brew & Bloom Café",
      details: true,
      programme: "sample",
      memberUserId: userId,
      visits: 1,
    });
    await signInAs("owner", { shopId });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await expect(page.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open");
    const side = page.locator('[data-portal-nav="side"]');
    await expect(side.getByRole("link", { name: "Feedback", exact: true })).toBeVisible();

    await member.goto(`/s/${shopCode}`);
    await member.getByTestId("landing-rate").click();
    await member.getByRole("radio", { name: "1 star" }).click();
    await member.getByRole("button", { name: "Send to the shop privately" }).click();
    await expect(member.getByRole("status").filter({ hasText: "Thank you" })).toBeVisible({
      timeout: SERVER_MS,
    });
    await post("feedback-jobs", { shopId });

    const item = side.getByRole("link", { name: "Feedback (1 awaiting you)" });
    await expect(item).toBeVisible({ timeout: SERVER_MS });
    await shoot("feedback-alert-1440", { fullPage: false });
    await page.setViewportSize({ width: 320, height: 700 });
    const more = page.getByRole("button", { name: "More (1 awaiting you)" });
    await expect(more).toBeVisible();
    await shoot("feedback-alert-320", { fullPage: false });
    await more.click();
    const sheet = page.getByRole("dialog", { name: "More" });
    await expect(sheet.getByRole("link", { name: "Feedback (1 awaiting you)" })).toBeVisible();
    await expect
      .poll(() =>
        sheet.evaluate((el) => el.getAnimations().every((a) => a.playState !== "running")),
      )
      .toBe(true);
    await shoot("feedback-alert-more-320", { fullPage: false });

    await sheet.getByRole("link", { name: "Feedback (1 awaiting you)" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Feedback" })).toBeVisible();
    await expect(page.getByTestId("nav-count")).toHaveCount(0, { timeout: SERVER_MS });
  } finally {
    await context.close();
  }
});
