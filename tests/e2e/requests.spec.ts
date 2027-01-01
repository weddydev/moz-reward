import path from "node:path";
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { recordAnimations, started } from "./support/animations";
import { watchNetwork } from "./support/quiet";
import { relay } from "./support/relay";
import { expect, newClientContext, test, testApiHeaders } from "./support/test";

// P1-12 journey 2 on the production build: a member asks for gold on their phone, the team's Requests queue shows
// it live (the shop stream; `/api/test/relay-realtime` does the worker's publish job, no worker runs in E2E), a
// staff member approves it with items, and the member's shop page updates live with the receipt. A second tab on
// the same request gets "already dealt with" (one receipt). Over the staff limit the award goes to the owner,
// who approves it; a reject needs a preset reason. Screenshots at 390, 320 and 1440 (.artifacts/screens/P1-12).

const NAME = "Aisha Khan"; // makeCustomerProfile's default name

// The queue and the member's page follow their streams (off by default in E2E, tests/e2e/support/test.ts).
test.use({ realtime: true });
/** An approval under 10 parallel workers on a laptop can take seconds (alone: ~0.1 s). */
const DECIDE_MS = 15_000;
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });

async function session(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<{ userId: string }> {
  const res = await request.post("/api/test/session", { data, headers: testApiHeaders() });
  expect(res.status(), "test session").toBe(200);
  return (await res.json()) as { userId: string };
}

/** A shop with the sample programme (+100 gold a visit) and the customer as a member with 5 visits. */
async function seedShop(request: APIRequestContext, userId: string): Promise<{ shopId: string }> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      details: true,
      programme: "sample",
      memberUserId: userId,
      member: { purchaseCount: 5, progressGold: 720, lastVisitDaysAgo: 3 },
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string };
}

/** Another device, signed in: the member's phone, or a second team member. */
async function device(
  browser: Browser,
  baseURL: string,
  data: Record<string, unknown>,
): Promise<{ context: BrowserContext; page: Page; userId: string }> {
  const context = await newClientContext(browser, baseURL);
  const { userId } = await session(context.request, data);
  return { context, page: await context.newPage(), userId };
}

/** The member opens the shop page with its stream open and taps "Request points". */
async function askForGold(member: Page, shopId: string): Promise<void> {
  await member.goto(`/shops/${shopId}`);
  await expect(member.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");
  await member.getByTestId("request-points").click();
  await expect(member.getByTestId("request-pending")).toBeVisible();
}

async function openQueue(page: Page, tab?: "awaiting"): Promise<void> {
  await page.goto(tab ? `/dashboard/requests?tab=${tab}` : "/dashboard/requests");
  await expect(page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();
  await expect(page.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open");
}

/** P2-02: the Requests page's tabs change the URL; the board follows once the server answers. */
async function openTab(page: Page, name: string, tab: string): Promise<void> {
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByTestId("requests-board")).toHaveAttribute("data-tab", tab);
}

/** Presses Tab until `target` has focus: at most 60 presses, so a focus trap or an unreachable control fails. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error("Tab never reached the target");
}

/** C-107: after an approval the panel shows the printed receipt; Done closes it. */
async function closeReceipt(page: Page): Promise<void> {
  const printed = page.getByTestId("approve-printed");
  await expect(printed.getByTestId("receipt-card")).toBeVisible();
  await printed.getByTestId("approve-done").click();
  await expect(printed).toHaveCount(0);
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

/** The widths where the board is a table: the narrowest and a common desktop, either side of the 1280 px step, and wide. */
const TABLE_WIDTHS = [1024, 1280, 1440] as const;
/** 25 characters, set on the page: the test session's member always has the short default name. */
const LONG_NAME = "Mohammed Abdurrahman Khan";

/**
 * P5-14 (S-01 walk): at 1280 px "Approve" read "Appro", and at 1024 px a name was "Ale…". Each label sits inside its
 * button and the name is not shortened. The button clips, so its label is measured, never a scroll width.
 */
async function rowFits(row: Locator): Promise<void> {
  const name = row.getByTestId("request-name");
  await name.evaluate((el, text) => {
    if (el.firstChild) el.firstChild.nodeValue = text;
  }, LONG_NAME);
  for (const label of [/^Approve/, /^Reject/]) {
    const button = row.getByRole("button", { name: label });
    const box = await button.boundingBox();
    const text = await button.locator(".m-txt").boundingBox();
    if (!box || !text) throw new Error("the button isn't drawn");
    // 12 px: the rounded end's own room, so the last letter isn't on the edge.
    expect(text.x, String(label)).toBeGreaterThanOrEqual(box.x + 12);
    expect(text.x + text.width, String(label)).toBeLessThanOrEqual(box.x + box.width - 12);
  }
  const cut = await name.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(cut, "the customer's name").toBeLessThanOrEqual(0);
  await expect(row.getByTestId("request-member-id")).toHaveCount(1);
  await expect(row.getByTestId("request-member-id")).toBeVisible();
}

test("[P1-12] J2: a request reaches the team live; staff approve it with items; the member sees the receipt live", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  // Two devices, several loads and three resizes: Linux WebKit can draw no frame for seconds after each (KI-10).
  test.setTimeout(120_000);
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    await signInAs("staff", { shopId });
    await openQueue(page);
    await expect(page.getByTestId("requests-empty")).toContainText("No open requests");

    await askForGold(member.page, shopId);
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    // No reload: the shop stream's hint refreshed the queue.
    const row = page.getByTestId("request-row");
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("request-name")).toHaveText(NAME);
    await expect(row.getByTestId("request-member-id")).toHaveText(/^[0-9A-Z]{3}-[0-9A-Z]{3}$/);
    await expect(row).toContainText("5 visits");
    await expect(row).toContainText(/Last visit \d{1,2} [A-Z][a-z]{2} \d{4}/);
    await expect(row).toHaveAttribute("data-status", "pending");

    const home = page.viewportSize(); // the steps after the shots run at the project's own size (KI-233)
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await noHorizontalScroll(page);
      await shoot(`requests-queue-${String(width)}`);
    }
    for (const width of TABLE_WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByTestId("requests-list").getByRole("table")).toBeVisible();
      await expect(async () => {
        await rowFits(row);
      }).toPass({ timeout: 5_000 });
      await noHorizontalScroll(page);
      await shoot(`requests-table-${String(width)}`, { fullPage: false });
    }
    if (home) await page.setViewportSize(home);

    await row.getByRole("button", { name: `Approve ${NAME}` }).click();
    const form = page.getByTestId("approve-form");
    await expect(form).toBeVisible();
    // The sample programme gives gold per visit: the amount is optional.
    await expect(form.getByLabel("Amount spent (£)")).not.toHaveAttribute("required", "");
    await form.getByLabel("Items (optional)").fill("Flat white, Croissant");
    await shoot("requests-approve-1440", { fullPage: false });
    await form.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +100 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
    await closeReceipt(page);
    await expect(page.getByTestId("requests-empty")).toBeVisible();
    await expect(page.getByTestId("request-row")).toHaveCount(0);

    // The member's phone: the pending state goes and the receipt shows, without a reload. Two steps, so a
    // failure says which one (KI-325): the approval's hint reaches the member's stream, then the refresh it
    // starts (a full render of the shop page) lands. Both get the approval's budget: the member's page sat idle
    // while the team page loaded, resized and approved, and under a full CI shard Linux WebKit can take seconds
    // to run it again (KI-10).
    const memberStream = member.page.getByTestId("realtime");
    await expect(memberStream).toHaveAttribute("data-realtime", "open", { timeout: DECIDE_MS });
    const eventsBefore = Number(await memberStream.getAttribute("data-realtime-events"));
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => Number(await memberStream.getAttribute("data-realtime-events")), {
        message: "the approval's hint reaches the member's stream",
        timeout: DECIDE_MS,
      })
      .toBeGreaterThan(eventsBefore);
    await expect(member.page.getByTestId("request-pending")).toHaveCount(0, { timeout: DECIDE_MS });
    const receipts = member.page
      .getByTestId("shop-receipts")
      .getByRole("list", { name: "Recent receipts" })
      .getByRole("listitem");
    await expect(receipts).toHaveCount(1);
    await expect(receipts.first()).toContainText("Receipt 1");
    await expect(receipts.first()).toContainText("+100 gold");
    await expect(receipts.first()).toContainText("Flat white, Croissant");
  } finally {
    await member.context.close();
  }
});

test("[P2-05] C-96: staff approve with a receipt photo; the private photo is served to the team once processed", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    await signInAs("staff", { shopId });
    await openQueue(page);
    await askForGold(member.page, shopId);
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    await page
      .getByTestId("request-row")
      .getByRole("button", { name: `Approve ${NAME}` })
      .click();
    const form = page.getByTestId("approve-form");
    // The photo goes from the browser to the private bucket with a presigned PUT; the form sends only its id.
    const chooser = page.waitForEvent("filechooser");
    await form.getByTestId("receipt-photo-add").click();
    await (await chooser).setFiles(path.join(__dirname, "fixtures", "shop-cover.jpg"));
    await expect(form.getByTestId("receipt-photo").getByRole("status")).toHaveText("Photo added.");
    await shoot("requests-approve-photo-1440", { fullPage: false });
    await form.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +100 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
    await closeReceipt(page);

    // The receipt's id, from the member's own receipt link.
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    // fix-qa-1212 Customer 4: the download is a button that fetches the PDF; its route is `data-href`.
    const pdf = member.page.locator('[data-href^="/api/me/receipts/"]').first();
    // The link arrives with the server refresh the relay's hint triggers: an end-state limit, as the member's
    // side of the approve above (CI 47758420186, webkit: 5 s wasn't enough on a starved runner, KI-104).
    await expect(pdf).toBeVisible({ timeout: DECIDE_MS });
    const receiptId = /\/api\/me\/receipts\/([^/]+)\/pdf/.exec(
      (await pdf.getAttribute("data-href")) ?? "",
    )?.[1];
    expect(receiptId, "receipt id").toBeTruthy();
    const photoUrl = `/api/shops/${shopId}/receipts/${String(receiptId)}/photo`;

    // Until the image job has run, the team is told it's still being prepared.
    const early = await page.request.get(photoUrl);
    expect(early.status()).toBe(404);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe("NOT_READY");
    const job = await page.request.post("/api/test/process-uploads", {
      data: { shopId },
      headers: testApiHeaders(),
    });
    expect(((await job.json()) as { results: { status: string }[] }).results).toEqual([
      expect.objectContaining({ status: "ready" }),
    ]);
    const res = await page.request.get(photoUrl, { headers: { Accept: "image/avif,image/webp" } });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toMatch(/^image\/(avif|webp)$/);
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    expect(res.headers()["content-security-policy"]).toBe(
      "default-src 'none'; sandbox; frame-ancestors 'none'",
    );
    expect((await res.body()).length).toBeGreaterThan(0);
    // The member never gets the team's photo route.
    expect((await member.context.request.get(photoUrl)).status()).toBe(403);
  } finally {
    await member.context.close();
  }
});

test("[P1-12] two tabs approve the same request: one receipt; the stale tab is told it was dealt with", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    await askForGold(member.page, shopId);
    await signInAs("staff", { shopId });
    const second = await page.context().newPage();
    await second.setViewportSize({ width: 1440, height: 900 });
    for (const tab of [page, second]) {
      await openQueue(tab);
      await expect(tab.getByTestId("request-row")).toHaveCount(1);
      await tab.getByRole("button", { name: `Approve ${NAME}` }).click();
      await expect(tab.getByTestId("approve-form")).toBeVisible();
    }

    await page.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +100 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
    // The second tab never got the hint (no relay): its approve reaches the server and is refused.
    await second.getByTestId("approve-submit").click();
    await expect(toasts(second)).toContainText("This request has already been dealt with.");
    await expect(second.getByTestId("approve-form")).toHaveCount(0);
    await expect(second.getByTestId("requests-empty")).toBeVisible();

    await member.page.reload();
    await expect(
      member.page
        .getByTestId("shop-receipts")
        .getByRole("list", { name: "Recent receipts" })
        .getByRole("listitem"),
    ).toHaveCount(1);
  } finally {
    await member.context.close();
  }
});

test.describe("offline counter", () => {
  // Going offline is this test's own doing: the decisions it sends (server action POSTs to the page), the error
  // reporter's tunnel and Next's `?_rsc=` fetches cut by the switch fail, and the browser logs each. Only those are
  // allowed (one regex, KI-84); an uncaught "Failed to fetch" (the bug) still fails the guard.
  test.use({
    guardAllow: [
      /^(?:requestfailed: (?:POST|GET) http:\/\/localhost:\d+\/(?:dashboard\/requests|api\/monitoring|[^\s]*[?&]_rsc=)\S* |console: Failed to load resource: )/,
    ],
  });

  test("[P2-02] offline counter: the queue says so and holds Approve and Reject; a decision sent as the connection drops says so", async ({
    page,
    browser,
    baseURL,
    signInAs,
  }) => {
    // P2-02 edge case "offline counter (queue disabled with clear message)"; P2-A close QA MAJOR 1: an approve sent
    // offline failed silently (an uncaught "Failed to fetch", nothing on screen).
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const member = await device(browser, baseURL ?? "", { role: "customer" });
    try {
      const { shopId } = await seedShop(page.request, member.userId);
      await askForGold(member.page, shopId);
      await signInAs("staff", { shopId });
      const quiet = watchNetwork(page);
      await openQueue(page);
      const approve = page.getByRole("button", { name: `Approve ${NAME}` });
      const reject = page.getByRole("button", { name: `Reject ${NAME}` });
      const offline = "You're offline. Check your connection and try again.";

      await approve.click();
      await expect(page.getByTestId("approve-form")).toBeVisible();
      // The page's lazy chunks and the Sentry SDK's: cutting the network before they have arrived fails that fetch
      // (KI-49).
      await quiet();
      await page.context().setOffline(true);
      await page.getByTestId("approve-submit").click();
      await expect(toasts(page)).toContainText(offline);
      await expect(page.getByTestId("approve-submit")).not.toHaveAttribute("aria-busy", "true");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("approve-form")).toHaveCount(0);

      await expect(page.getByTestId("requests-offline")).toContainText("You're offline");
      await expect(approve).toBeDisabled();
      await expect(reject).toBeDisabled();
      await page.context().setOffline(false);
      await expect(page.getByTestId("requests-offline")).toHaveCount(0);
      await expect(approve).toBeEnabled();

      await reject.click();
      const form = page.getByTestId("reject-form");
      await form.getByRole("radio", { name: "No purchase made" }).check();
      await page.context().setOffline(true);
      await form.getByTestId("reject-submit").click();
      await expect(toasts(page)).toContainText(offline);
      await expect(form.getByTestId("reject-submit")).not.toHaveAttribute("aria-busy", "true");
      await page.context().setOffline(false);
      // Nothing was decided: the request is still open.
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("request-row")).toHaveCount(1);
    } finally {
      await member.context.close();
    }
  });
});

test("[P1-12] over the staff limit the owner approves; a reject needs a preset reason", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    // A staff member who may award at most 50 gold at once; a visit earns 100.
    await signInAs("staff", { shopId, perAwardLimit: 50 });
    await askForGold(member.page, shopId);
    await openQueue(page);
    await page.getByRole("button", { name: `Approve ${NAME}` }).click();
    await page.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(
      "+100 gold is over your limit, so the owner will approve it.",
    );
    // P2-02: the request leaves Pending for the Awaiting owner tab.
    await expect(page.getByTestId("requests-empty")).toBeVisible();
    await openTab(page, "Awaiting owner", "awaiting");
    const row = page.getByTestId("request-row");
    await expect(row).toHaveAttribute("data-status", "awaiting_owner");
    await expect(row).toContainText("Needs the owner");
    await expect(row.getByTestId("request-waiting")).toHaveText(
      "Waiting for the owner to approve +100 gold",
    );
    await expect(row.getByRole("button", { name: `Approve ${NAME}` })).toHaveCount(0);
    await noHorizontalScroll(page);
    await shoot("requests-waiting-for-owner-390");

    const owner = await device(browser, baseURL ?? "", { role: "owner", shopId });
    try {
      await openQueue(owner.page, "awaiting");
      const ownerRow = owner.page.getByTestId("request-row");
      const proposal = ownerRow.getByTestId("request-proposal");
      await expect(proposal).toHaveText("Proposed: +100 gold");
      // P5-14: a proposal is never shortened, or the gold at its end would be hidden (amounts in rupees are long).
      const home = owner.page.viewportSize();
      for (const width of TABLE_WIDTHS) {
        await owner.page.setViewportSize({ width, height: 800 });
        await expect(owner.page.getByTestId("requests-list").getByRole("table")).toBeVisible();
        // Retried: right after a resize the columns are still the last width's for a moment.
        await expect(async () => {
          const cut = await proposal.evaluate((el) => {
            el.textContent =
              "Proposed: PKR\u00a0125,000.00 · Flat white, Cinnamon bun, Almond croissant · +1,250 gold";
            return el.scrollWidth - el.clientWidth;
          });
          expect(cut, `the proposal at ${String(width)}`).toBeLessThanOrEqual(0);
          await rowFits(ownerRow);
        }).toPass({ timeout: 5_000 });
      }
      if (home) await owner.page.setViewportSize(home);
      await ownerRow.getByRole("button", { name: `Approve ${NAME}` }).click();
      const form = owner.page.getByTestId("approve-form");
      await expect(form.getByTestId("approve-proposal")).toContainText(
        "Your team proposed +100 gold",
      );
      await form.getByTestId("approve-submit").click();
      await expect(toasts(owner.page)).toContainText(
        `Approved: +100 gold for ${NAME}. Receipt 1.`,
        {
          timeout: DECIDE_MS,
        },
      );
      await closeReceipt(owner.page);
      await expect(owner.page.getByTestId("requests-empty")).toBeVisible();
    } finally {
      await owner.context.close();
    }
    // The owner's decision reaches the staff queue through the shop stream.
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("requests-empty")).toBeVisible();

    // A second visit, rejected: the reason is required, the note stays with the team.
    await openTab(page, "Pending", "pending");
    await askForGold(member.page, shopId);
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    await page.getByRole("button", { name: `Reject ${NAME}` }).click();
    const reject = page.getByTestId("reject-form");
    await reject.getByTestId("reject-submit").click();
    await expect(reject).toContainText("Choose a reason.");
    await reject.getByRole("radio", { name: "No purchase made" }).check();
    await reject.getByLabel("Note (optional)").fill("Card declined at the till");
    await shoot("requests-reject-390", { fullPage: false });
    await reject.getByTestId("reject-submit").click();
    await expect(toasts(page)).toContainText(`Request from ${NAME} rejected.`);
    await expect(page.getByTestId("requests-empty")).toBeVisible();

    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    await expect(member.page.getByTestId("request-pending")).toHaveCount(0);
    // PRODUCT §5: with the shop's page open the member is told there and then, in the bell's words (no reason).
    await expect(toasts(member.page)).toContainText(
      "Brew & Bloom Café couldn't approve your points request.",
    );
  } finally {
    await member.context.close();
  }
});

test("[P1-12] the owner's Requests nav counts the requests awaiting them, live; staff see no count (code review M3)", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    // The owner waits on the dashboard home (not the Requests page): the count is how they find out.
    await signInAs("owner", { shopId });
    await page.goto("/dashboard");
    await expect(page.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open");
    const dock = page.locator('[data-portal-nav="bottom"]');
    await expect(dock.getByRole("link", { name: "Requests", exact: true })).toBeVisible();
    await expect(page.getByTestId("nav-count")).toHaveCount(0);

    // A staff member who may award at most 50 gold sends a 100-gold visit to the owner.
    const staff = await device(browser, baseURL ?? "", {
      role: "staff",
      shopId,
      perAwardLimit: 50,
    });
    try {
      await staff.page.setViewportSize({ width: 390, height: 844 });
      await askForGold(member.page, shopId);
      await openQueue(staff.page);
      await staff.page.getByRole("button", { name: `Approve ${NAME}` }).click();
      await staff.page.getByTestId("approve-submit").click();
      // P2-02: routed to the owner, it leaves the Pending tab.
      await expect(toasts(staff.page)).toContainText(
        "+100 gold is over your limit, so the owner will approve it.",
        { timeout: DECIDE_MS },
      );
      await expect(staff.page.getByTestId("requests-empty")).toBeVisible();
      expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
      // Staff can't approve it, so their nav shows no count.
      await expect(staff.page.getByTestId("nav-count")).toHaveCount(0);
    } finally {
      await staff.context.close();
    }

    const item = dock.getByRole("link", { name: "Requests (1 awaiting you)" });
    await expect(item).toBeVisible();
    await expect(item.getByTestId("nav-count")).toHaveText("1");
    await noHorizontalScroll(page);
    await shoot("requests-owner-count-390", { fullPage: false });
    await page.setViewportSize({ width: 320, height: 700 });
    await noHorizontalScroll(page);
    await shoot("requests-owner-count-320", { fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    const side = page.locator('[data-portal-nav="side"]');
    await expect(side.getByRole("link", { name: "Requests (1 awaiting you)" })).toBeVisible();
    await shoot("requests-owner-count-1440", { fullPage: false });

    // The owner approves it: the count goes. P2-02: the item opens the Awaiting owner tab.
    await side.getByRole("link", { name: "Requests (1 awaiting you)" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Requests" })).toBeVisible();
    await expect(page.getByTestId("requests-board")).toHaveAttribute("data-tab", "awaiting");
    // Back to a phone: at 1440 a phone project draws 4320 px wide frames and WebKit falls behind (KI-233).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: `Approve ${NAME}` }).click();
    await page.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +100 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
    await relay(page.request, shopId);
    await expect(page.getByTestId("nav-count")).toHaveCount(0, { timeout: DECIDE_MS });
  } finally {
    await member.context.close();
  }
});

/** P2-02: a shop giving 2 gold per £1, with quick-picks, and the customer as a member (5 visits). */
async function seedPerPoundShop(
  request: APIRequestContext,
  userId: string,
): Promise<{ shopId: string }> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      details: true,
      programme: "per_pound",
      memberUserId: userId,
      member: { purchaseCount: 5, progressGold: 120, lastVisitDaysAgo: 3 },
      quickPicks: [
        { label: "Flat white", pricePence: 340 },
        { label: "Croissant", pricePence: 295 },
        { label: "Loyalty stamp", pricePence: null },
      ],
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string };
}

test("[P2-02] Requests tabs: a live arrival slides in, quick-picks and the live gold preview, then Approved today", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedPerPoundShop(page.request, member.userId);
    await signInAs("owner", { shopId });
    await openQueue(page);
    await expect(page.getByTestId("requests-board")).toHaveAttribute("data-tab", "pending");
    await expect(page.getByRole("tab", { name: /^Pending/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("requests-empty")).toContainText("No open requests");

    await askForGold(member.page, shopId);
    expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);
    const row = page.getByTestId("request-row");
    await expect(row).toHaveCount(1);
    // DESIGN §8.7: it arrived while the page was open, so it slides in with the gold highlight.
    await expect(row).toHaveAttribute("data-arrived", "");
    await expect(page.getByRole("tab", { name: /^Pending/ })).toContainText("1");

    await row.getByRole("button", { name: `Approve ${NAME}` }).click();
    const form = page.getByTestId("approve-form");
    await expect(form).toBeVisible();
    await expect(form.getByTestId("approve-pad")).toHaveCount(0); // desktop: a text field
    const amount = form.getByLabel("Amount spent (£)");
    await expect(amount).toHaveAttribute("required", "");
    await expect(form.getByTestId("approve-gold")).toHaveAttribute("data-kind", "needs-amount");

    // A quick-pick adds the item and its price; two add up; the gold follows (2 per £1, rounded down).
    await form.getByRole("button", { name: "Flat white £3.40" }).click();
    await expect(amount).toHaveValue("3.40");
    await expect(form.getByTestId("approve-gold-value")).toHaveText("+6 gold");
    await form.getByRole("button", { name: "Croissant £2.95" }).click();
    await expect(amount).toHaveValue("6.35");
    await expect(form.getByTestId("approve-gold-value")).toHaveText("+12 gold");

    // A typed amount wins over the picks from then on.
    await amount.fill("42");
    await expect(form.getByTestId("approve-gold-value")).toHaveText("+84 gold");
    await form.getByRole("button", { name: "Loyalty stamp" }).click();
    await expect(amount).toHaveValue("42");
    await expect(form.getByTestId("approve-submit")).toHaveText("Confirm and issue +84 gold");
    await shoot("requests-approve-panel-1440", { fullPage: false });

    await form.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +84 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
    await closeReceipt(page);
    await expect(page.getByTestId("requests-empty")).toBeVisible();

    await openTab(page, "Approved today", "approved");
    await expect(page).toHaveURL(/\?tab=approved$/);
    const done = page.getByTestId("request-row");
    await expect(done).toHaveCount(1);
    await expect(done).toHaveAttribute("data-status", "approved");
    await expect(done.getByTestId("request-outcome")).toHaveText(/^\+84 gold at \d{2}:\d{2}$/);
    await expect(page.getByRole("tab", { name: /^Approved today/ })).toContainText("1");
    await shoot("requests-approved-today-1440");

    await openTab(page, "Expired", "expired");
    await expect(page.getByTestId("requests-empty")).toContainText("No expired requests");
  } finally {
    await member.context.close();
  }
});

test("[P2-02] on a phone Approve opens a number pad; the amount and gold follow the keys", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedPerPoundShop(page.request, member.userId);
    await signInAs("staff", { shopId });
    await askForGold(member.page, shopId);
    await openQueue(page);
    await page.getByRole("button", { name: `Approve ${NAME}` }).click();
    const form = page.getByTestId("approve-form");
    const pad = form.getByTestId("approve-pad");
    await expect(pad).toBeVisible();
    const amount = form.getByLabel("Amount spent (£)");
    await expect(amount).toHaveAttribute("inputmode", "none");

    for (const key of ["1", "2", "Decimal point", "5", "0", "9"]) {
      await pad.getByRole("button", { name: key, exact: true }).click();
    }
    await expect(amount).toHaveValue("12.50"); // a third decimal is ignored
    await expect(form.getByTestId("approve-gold-value")).toHaveText("+25 gold");
    await pad.getByRole("button", { name: "Delete" }).click();
    await expect(amount).toHaveValue("12.5");
    await expect(form.getByTestId("approve-submit")).toHaveText("Confirm and issue +25 gold");
    await noHorizontalScroll(page);
    await shoot("requests-number-pad-390", { fullPage: false });
    await page.setViewportSize({ width: 320, height: 640 });
    await noHorizontalScroll(page);
    await shoot("requests-number-pad-320", { fullPage: false });

    await form.getByTestId("approve-submit").click();
    await expect(toasts(page)).toContainText(`Approved: +25 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });
  } finally {
    await member.context.close();
  }
});

test("[P2-02] keyboard only on desktop: Tab to a request, approve it, the receipt prints (400 ms, no stamp), Enter closes", async ({
  page,
  browser,
  baseURL,
  signInAs,
  shoot,
  isMobile,
}) => {
  test.skip(isMobile, "keyboard: desktop projects");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const member = await device(browser, baseURL ?? "", { role: "customer" });
  try {
    const { shopId } = await seedShop(page.request, member.userId);
    await askForGold(member.page, shopId);
    await signInAs("staff", { shopId });
    await openQueue(page);
    await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
    await recordAnimations(page);

    // No pointer from here on: Tab reaches the row's Approve button.
    await tabTo(page, page.getByRole("button", { name: `Approve ${NAME}` }));
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "Process request" });
    const form = panel.getByTestId("approve-form");
    await expect(form).toBeVisible();
    // The dialog takes focus first (its name is read); Tab moves into the form.
    await tabTo(page, form.getByLabel("Amount spent (£)"));
    await page.keyboard.type("4.50");
    await tabTo(page, form.getByLabel("Items (optional)"));
    await page.keyboard.type("Flat white");
    await page.keyboard.press("Enter"); // submits the form from a field
    await expect(toasts(page)).toContainText(`Approved: +100 gold for ${NAME}. Receipt 1.`, {
      timeout: DECIDE_MS,
    });

    // C-107 (DESIGN §8.5, dashboard): the receipt prints upward in 400 ms; the stamp simply shows.
    const printed = panel.getByTestId("approve-printed");
    const card = printed.getByTestId("receipt-card");
    await expect(card).toHaveAttribute("data-print", "dashboard");
    await expect(card).toContainText("Digital receipt — not a VAT invoice");
    await expect(card.getByTestId("receipt-number")).toHaveText("1");
    await expect(card).toContainText("Flat white");
    const prints = await started(page, ".m-receipt");
    expect(prints.map((a) => [a.source, a.timing.duration])).toEqual([["script", 400]]);
    const [from, to] = prints[0]?.keyframes ?? [];
    expect(String(from?.["transform"])).toMatch(/^translateY\(24px\)$/);
    // Engines shorten `inset(0 0 100% 0)` to `inset(0 0 100%)` (the same shape); compare without units.
    expect(String(from?.["clipPath"]).replace(/px/g, "")).toMatch(/^inset\(0 0 100%( 0)?\)$/);
    expect(String(to?.["transform"])).toBe("none");
    expect(String(to?.["clipPath"]).replace(/px/g, "")).toMatch(/^inset\(0( 0)*\)$/);
    expect(await started(page, ".m-receipt-stamp")).toEqual([]);
    await expect(printed.getByTestId("approve-done")).toBeFocused();
    await shoot("requests-receipt-printed-1440", { fullPage: false });

    await page.keyboard.press("Enter");
    await expect(panel).toBeHidden();
    await expect(page.getByTestId("requests-empty")).toBeVisible();
  } finally {
    await member.context.close();
  }
});

// Human, 23 Dec 2026 (the demo): on a slow connection a request just approved stayed in the list, was tapped again and
// refused, and the next amount went to another request. Here the refreshed page never arrives until it is let go.
for (const where of ["/dashboard/requests", "/dashboard"])
  for (const decision of ["approve", "reject"] as const)
    test(`[P2-02] ${where}: a request leaves the list as soon as it is decided (${decision}), before the page refreshes`, async ({
      page,
      browser,
      baseURL,
      signInAs,
    }) => {
      test.setTimeout(120_000);
      const member = await device(browser, baseURL ?? "", { role: "customer" });
      try {
        const { shopId } = await seedPerPoundShop(page.request, member.userId);
        await askForGold(member.page, shopId);
        await signInAs("owner", { shopId });
        await page.goto(where);
        const row = page.getByTestId("request-row");
        await expect(row).toHaveCount(1);

        let letGo = (): void => undefined;
        const held = new Promise<void>((resolve) => {
          letGo = resolve;
        });
        await page.route(
          (url) => url.pathname.startsWith("/dashboard"),
          async (route) => {
            if (route.request().method() === "GET" && route.request().headers()["rsc"]) await held;
            await route.continue().catch(() => undefined);
          },
        );
        if (decision === "approve") {
          await row.getByRole("button", { name: `Approve ${NAME}` }).click();
          await page.getByLabel("Amount spent (£)").fill("20");
          await page.getByTestId("approve-submit").click();
          await closeReceipt(page);
        } else {
          await row.getByRole("button", { name: `Reject ${NAME}` }).click();
          await page.getByTestId("reject-form").getByRole("radio").first().check();
          await page.getByTestId("reject-submit").click();
          await expect(toasts(page)).toContainText(`Request from ${NAME} rejected.`, {
            timeout: DECIDE_MS,
          });
        }
        await expect(row).toHaveCount(0);
        await expect(page.getByTestId("requests-empty")).toBeVisible();
        if (where === "/dashboard/requests")
          await expect(page.getByRole("tab", { name: /^Pending/ })).not.toContainText("1");
        letGo();
        await expect(row).toHaveCount(0);
      } finally {
        await member.context.close();
      }
    });
