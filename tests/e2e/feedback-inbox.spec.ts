import { relay } from "./support/relay";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";
import type { APIRequestContext, Locator } from "@playwright/test";

/** P3-03 on the production build: a low private rating reaches the shop's team. */
test.use({ realtime: true });
const SERVER_MS = 15_000;
/** ReviewSheet drops a tap within 300 ms of a new step (`DOUBLE_TAP_MS`): a person can't read and tap that fast, a
 * script can, so a click on a just-shown step waits as a person would (KI-401). */
const asAPerson = async (step: Locator): Promise<void> => {
  await expect(step).toBeVisible({ timeout: 15_000 });
  await step.page().waitForTimeout(400);
};

async function seed<T>(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const res = await request.post(`/api/test/${path}`, { data, headers: testApiHeaders() });
  expect(res.status(), path).toBe(200);
  return (await res.json()) as T;
}

test("[P3-03] 1 star badges Feedback on the owner's open dashboard; opening the page clears it", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const post = (path: string, data: Record<string, unknown>, request = page.request) =>
    seed<{ userId: string; shopId: string; shopCode: string }>(request, path, data);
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
    await member.getByTestId("review-submit").click(); // fix-qa-1212 Customer 8
    await asAPerson(
      member.getByRole("dialog", { name: "What could Brew & Bloom Café do better?" }),
    );
    await member.getByRole("button", { name: "Send to the shop", exact: true }).click();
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

test("[P3-03] the team filters and pages its feedback, and replies once; a colleague who was slower sees that reply", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
  browserName,
  isMobile,
}) => {
  test.setTimeout(120_000);
  // Twenty shots (ten states × 320/1440, the 1440 ones full-page at DPR 3 on iphone14) plus two contexts: on a loaded CI
  // WebKit shard the journey reached its second-to-last pair at the end of the 192 s budget on all three attempts (CI
  // 48303216378 iphone14; KI-10 "journeys with many full-page shots"). An end-state limit, not a timing check.
  if (browserName === "webkit" || isMobile) test.setTimeout(300_000);
  const NOTE = "Cold coffee 😕 <script>alert(1)</script>\nالقهوة باردة";
  const REPLY = "Sorry about that, Aisha. We've fixed the machine.";
  const context = await newClientContext(browser, baseURL ?? "");
  try {
    const { userId } = await seed<{ userId: string }>(context.request, "session", {
      role: "customer",
      profile: true,
    });
    const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
      status: "active",
      name: "Brew & Bloom Café",
      memberUserId: userId,
    });
    await signInAs("owner", { shopId });
    await page.goto("/dashboard/feedback");
    await expect(page.getByText("No ratings yet")).toBeVisible({ timeout: SERVER_MS });
    await expect(page.getByText("No feedback yet")).toBeVisible();
    const both = async (name: string, fullPage = true): Promise<void> => {
      const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await shoot(`${name}-${String(width)}`, { fullPage });
      }
      if (home) await page.setViewportSize(home);
    };
    await both("feedback-empty", false);

    await seed(page.request, "feedback", { shopId, userId, stars: 5, count: 29 });
    await seed(page.request, "feedback", { shopId, userId, stars: 1, note: NOTE });
    await page.reload();
    // (29 × 5 + 1) / 30 = 4.87
    await expect(page.getByTestId("feedback-average")).toHaveText(
      "4.9out of 5, from 30 ratings, all time",
      {
        timeout: SERVER_MS,
      },
    );
    const rows = page.getByTestId("feedback-row");
    await expect(rows).toHaveCount(25);
    await page.getByRole("link", { name: "Show older feedback" }).click();
    await expect(rows).toHaveCount(5, { timeout: SERVER_MS });
    await both("feedback-older");
    await page.getByRole("link", { name: "Back to the newest" }).click();
    await expect(rows).toHaveCount(25, { timeout: SERVER_MS });
    await both("feedback-inbox", false);

    await page.getByLabel("Rating", { exact: true }).selectOption("2 stars");
    await expect(page.getByText("No feedback fits these filters.")).toBeVisible({
      timeout: SERVER_MS,
    });
    await both("feedback-no-match", false);
    await page.getByLabel("Rating", { exact: true }).selectOption("1 star");
    await expect(rows).toHaveCount(1, { timeout: SERVER_MS });
    await page.getByLabel("Reply", { exact: true }).selectOption("No reply");
    await expect(page).toHaveURL(/\?stars=1&replied=no$/, { timeout: SERVER_MS });
    await both("feedback-filtered", false);
    await rows.getByRole("link").focus();
    await page.keyboard.press("Enter");
    const detail = page.getByTestId("feedback-detail");
    await expect(detail).toContainText("<script>alert(1)</script>", { timeout: SERVER_MS });
    await both("feedback-detail");

    // A colleague opens the same feedback before the owner's reply.
    await seed(context.request, "session", { role: "staff", shopId });
    const colleague = await context.newPage();
    await colleague.goto(page.url());
    await colleague.getByLabel("Your reply").fill("We'll look into it.");

    await page.getByLabel("Your reply").fill(REPLY);
    await page.getByRole("button", { name: "Send reply" }).focus();
    await page.keyboard.press("Enter");
    const reply = page.getByTestId("feedback-reply");
    await expect(reply).toContainText(REPLY, { timeout: SERVER_MS });
    await expect(reply.getByRole("heading", { name: "Reply" })).toBeFocused();
    await expect(reply.getByRole("button")).toHaveCount(0);
    await both("feedback-replied");
    await page.goto("/dashboard/feedback");
    await expect(rows.first()).toContainText("Replied", { timeout: SERVER_MS });
    await both("feedback-inbox-replied", false);

    await colleague.getByRole("button", { name: "Send reply" }).click();
    await expect(colleague.getByTestId("feedback-reply")).toContainText(REPLY, {
      timeout: SERVER_MS,
    });
    await expect(colleague.getByRole("button", { name: "Send reply" })).toHaveCount(0);

    await page.goto("/dashboard");
    const latest = page.getByTestId("overview-feedback");
    // After a navigation the page streams in behind the route's Loading fallback, and Linux WebKit reveals it on a
    // rendering update it can hold back for seconds after `both()`'s live resize (KI-104, KI-10): the 15 s limit.
    await expect(latest.getByRole("listitem")).toHaveCount(3, { timeout: SERVER_MS });
    await both("feedback-overview");
  } finally {
    await context.close();
  }
});

test("[P3-03] a lapsed plan keeps feedback readable and pauses the reply", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  const context = await newClientContext(browser, baseURL ?? "");
  try {
    const { userId } = await seed<{ userId: string }>(context.request, "session", {
      role: "customer",
      profile: true,
    });
    const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
      status: "active",
      memberUserId: userId,
    });
    await seed(page.request, "shop-plan", { shopId, type: "monthly", expiresInDays: -10 });
    const feedback = { shopId, userId, stars: 2, note: "Long wait." };
    const { ids } = await seed<{ ids: string[] }>(page.request, "feedback", feedback);
    await signInAs("owner", { shopId });
    await page.goto(`/dashboard/feedback/${ids[0] ?? ""}`);
    await expect(page.getByTestId("feedback-detail")).toContainText("Long wait.", {
      timeout: SERVER_MS,
    });
    await expect(page.getByTestId("plan-lock")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reply" })).toBeDisabled();
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await shoot(`feedback-locked-${String(width)}`);
    }
  } finally {
    await context.close();
  }
});

for (const stars of [1, 5]) {
  test(`[P3-03] a new ${String(stars)} star review shows for the shop and the customer without a reload`, async ({
    page,
    browser,
    baseURL,
    signInAs,
    shoot,
  }) => {
    test.setTimeout(90_000);
    const NOTE = "The new blend is lovely.";
    const context = await newClientContext(browser, baseURL ?? "");
    try {
      const { userId } = await seed<{ userId: string }>(context.request, "session", {
        role: "customer",
        profile: true,
      });
      const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
        status: "active",
        name: "Brew & Bloom Café",
        details: true,
        programme: "sample",
        memberUserId: userId,
        visits: 1,
      });
      await signInAs("owner", { shopId });
      await page.goto("/dashboard/feedback");
      await expect(page.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open");
      await expect(page.getByText("No feedback yet")).toBeVisible();
      await expect(page.getByTestId("feedback-no-google")).toHaveCount(0);

      const member = await context.newPage();
      await member.goto(`/shops/${shopId}?rate=1`);
      const sheet = member.getByRole("dialog", { name: "How was Brew & Bloom Café?" });
      await sheet
        .getByRole("radio", { name: stars === 1 ? "1 star" : "5 stars" })
        .click({ timeout: SERVER_MS });
      await sheet.getByTestId("review-submit").click();
      const ask = member.getByRole("dialog", { name: "What could Brew & Bloom Café do better?" });
      await asAPerson(ask);
      await ask.getByLabel("Add a note (optional)").fill(NOTE);
      // By key: a click this soon after Submit can fall in the double-tap guard (KI-296).
      await ask.getByRole("button", { name: "Send to the shop" }).press("Enter");
      const heard = member.getByRole("dialog", { name: "We heard you" });
      await expect(heard.getByRole("status").filter({ hasText: "Thank you" })).toBeVisible({
        timeout: SERVER_MS,
      });
      // The sheet still says so once the page behind it has the new review.
      const own = member.getByTestId("own-feedback");
      await expect(own).toContainText(NOTE, { timeout: SERVER_MS });
      await expect(heard.getByRole("status").filter({ hasText: "Thank you" })).toBeVisible();

      await relay(context.request, shopId);
      await expect(page.getByText(NOTE)).toBeVisible({ timeout: SERVER_MS });
      await expect(page.getByTestId("feedback-average")).toContainText(stars.toFixed(1));
      await shoot(`feedback-live-${String(stars)}`);
    } finally {
      await context.close();
    }
  });
}

test("[P3-03] a shop without a Google Place ID is told customers can't post on Google yet", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.slow(); // the phone project draws the 1440 shot too (KI-233)
  const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
    status: "active",
    name: "Brew & Bloom Café",
    programme: "sample",
  });
  await signInAs("owner", { shopId });
  await page.goto("/dashboard/feedback");
  const notice = page.getByTestId("feedback-no-google");
  await expect(notice).toBeVisible({ timeout: SERVER_MS });
  const size = page.viewportSize();
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await shoot(`feedback-no-google-${String(width)}`);
  }
  if (size) await page.setViewportSize(size);
  await notice.getByRole("link", { name: "Open Settings" }).click();
  await expect(page.getByLabel("Google Place ID")).toBeVisible({ timeout: SERVER_MS });
});

test("[P3-03] the customer sees their own feedback, and the shop's reply as it arrives", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const NOTE = "Cold coffee 😕 <script>alert(1)</script>\nالقهوة باردة";
  const REPLY = "Sorry about that, Aisha. <b>The machine</b> is fixed.";
  const context = await newClientContext(browser, baseURL ?? "");
  try {
    const { userId } = await signInAs("customer", { profile: true });
    const { shopId } = await seed<{ shopId: string }>(page.request, "shop", {
      status: "active",
      name: "Brew & Bloom Café",
      details: true,
      programme: "sample",
      memberUserId: userId,
    });
    await page.goto(`/shops/${shopId}`);
    await expect(page.getByTestId("shop-rate")).toBeVisible({ timeout: SERVER_MS });
    const card = page.getByTestId("own-feedback");
    await expect(card).toHaveCount(0);

    const { ids } = await seed<{ ids: string[] }>(page.request, "feedback", {
      shopId,
      userId,
      stars: 1,
      note: NOTE,
    });
    await seed(page.request, "feedback", { shopId, userId, stars: 5 });
    await page.reload();
    await expect(card.getByRole("listitem")).toHaveCount(2, { timeout: SERVER_MS });
    await expect(card).toContainText("<script>alert(1)</script>");
    await expect(page.getByTestId("own-feedback-reply")).toHaveCount(0);
    await expect(page.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");

    await seed(context.request, "session", { role: "owner", shopId });
    const owner = await context.newPage();
    await owner.goto(`/dashboard/feedback/${ids[0] ?? ""}`);
    await owner.getByLabel("Your reply").fill(REPLY);
    await owner.getByRole("button", { name: "Send reply" }).click();
    await expect(owner.getByTestId("feedback-reply")).toContainText(REPLY, { timeout: SERVER_MS });
    await relay(context.request, shopId);

    const first = card.getByRole("listitem").first();
    await expect(first).toContainText(REPLY, { timeout: SERVER_MS });
    await expect(first).toContainText("Brew & Bloom Café replied");
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await shoot(`own-feedback-${String(width)}`);
    }

    // Where the reply notice leads, without motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`/shops/${shopId}#feedback-${ids[0] ?? ""}`);
    await expect(first.getByText(REPLY)).toBeInViewport({ timeout: SERVER_MS });
  } finally {
    await context.close();
  }
});
