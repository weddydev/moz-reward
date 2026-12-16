import {
  heard,
  type Heard,
  listen,
  markupProblems,
  saidTwice,
  smallTargets,
} from "./markup-checks";
import { relay } from "../support/relay";
import { expect, test, testApiHeaders } from "../support/test";
import type { Page } from "@playwright/test";

/**
 * P5-09 step C on the production build: what a screen reader is told (`listen`), each thing once. The markup of every
 * page and dialog (targets, nested regions, linked errors) is the sweep's; here things happen. What is really spoken
 * needs a person (plan docs/plans/p5-09.md §4).
 */
test.use({ realtime: true });
// Each waits out the echo of what was said, some in two browsers: 30 s is too little for WebKit on a busy machine.
test.beforeEach(() => {
  test.slow();
});
const SERVER_MS = 15_000;
const SHOP = "Brew & Bloom Café";

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

const seedShop = (page: Page, over: Record<string, unknown> = {}): Promise<{ shopId: string }> =>
  post(page, "shop", { status: "active", name: SHOP, details: true, programme: "sample", ...over });

/** Waits until something matching was said, lets any echo of it come, and returns everything said. */
async function whenHeard(page: Page, what: RegExp): Promise<Heard[]> {
  await expect
    .poll(async () => (await heard(page)).filter((h) => what.test(h.text)).length, {
      message: `heard: ${String(what)}`,
      timeout: SERVER_MS,
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(2_500);
  const all = await heard(page);
  expect(
    all.filter((h) => what.test(h.text)).map((h) => h.text),
    `${String(what)} once`,
  ).toHaveLength(1);
  expect(saidTwice(all), "nothing said twice").toEqual([]);
  return all;
}

for (const reduced of [false, true]) {
  test(`[P5-09] gold credited and a reward unlocked are announced once${reduced ? " under reduced motion" : ""}`, async ({
    page,
    signInAs,
  }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
    await listen(page);
    const { userId } = await signInAs("customer");
    const { shopId } = await seedShop(page, {
      memberUserId: userId,
      member: { purchaseCount: 9, progressGold: 950 },
      celebrate: false,
    });
    await page.goto(`/vault/${shopId}`);
    await expect(page.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");
    await post(page, "approve-visit", { shopId, userId, amountPence: 840 });
    await relay(page.request, shopId);
    const all = await whenHeard(page, /gold at Brew & Bloom Café\./);
    const said = all.find((h) => /gold at/.test(h.text));
    expect(said?.how).toBe("polite");
    expect(said?.text).toMatch(/^\+\d+ gold at Brew & Bloom Café\. .+ \d+ rewards unlocked\.$/);
  });
}

test("[P5-09] a request sent by a member is said once there, and once to the shop's team", async ({
  page,
  browser,
  baseURL,
  signInAs,
}) => {
  await listen(page);
  const { userId } = await signInAs("customer");
  const { shopId } = await seedShop(page, { memberUserId: userId, member: { purchaseCount: 2 } });
  await page.goto(`/shops/${shopId}`);

  const context = await browser.newContext({ ...(baseURL ? { baseURL } : {}) });
  try {
    const team = await context.newPage();
    await listen(team);
    await post(team, "session", { role: "staff", shopId });
    await team.goto("/dashboard/requests");
    await expect(team.getByTestId("shop-realtime")).toHaveAttribute("data-realtime", "open", {
      timeout: SERVER_MS,
    });

    await page.getByTestId("request-points").click();
    await whenHeard(page, /^Request sent\./);
    await relay(page.request, shopId);
    await whenHeard(team, /^New request\.$/);
  } finally {
    await context.close();
  }
});

test("[P5-09] a status that arrives with its text in it is said, inside a dialog too", async ({
  page,
  signInAs,
}) => {
  await listen(page);
  await signInAs("customer");
  await page.goto("/me/privacy");
  await page.getByTestId("privacy-export-ask").click();
  await whenHeard(page, /^We're preparing your copy/);
});

test("[P5-09] a refused form: each message is linked to its field", async ({ page, signInAs }) => {
  const refused = async (what: string): Promise<void> => {
    await expect(page.locator('[role="alert"]:visible, .m-field-err:visible').first()).toBeVisible({
      timeout: SERVER_MS,
    });
    expect(await markupProblems(page), what).toEqual([]);
    const loose = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          'main [role="alert"], dialog [role="alert"], .m-field-err',
        ),
      ]
        .filter((el) => el.checkVisibility() && el.textContent.trim() !== "")
        .filter(
          (el) => !el.id || !document.querySelector(`[aria-describedby~="${CSS.escape(el.id)}"]`),
        )
        .map((el) => el.textContent),
    );
    expect(loose, `${what}: a message no field is described by`).toEqual([]);
  };
  const { userId } = await signInAs("customer");
  await post(page, "market-adult", { userId });
  const { ids } = await post<{ ids: string[] }>(page, "market-listings", {
    sellerName: "Live Seller",
    listings: [{ title: "Oak desk lamp", pricePence: 1_500, category: "home", district: "NW1" }],
  });
  await page.goto(`/market/${ids[0] ?? ""}`);
  await page.getByTestId("market-report").click();
  const sheet = page.getByRole("dialog");
  await sheet.getByTestId("report-send").click();
  await expect(sheet.getByTestId("report-reason-error")).toBeVisible();
  await refused("report");

  await page.goto("/market/sell");
  await page.getByTestId("sell-submit").click();
  await refused("sell");
});

test("[P5-09] the checks see a target too small, a region in a region and an error with no field", async ({
  page,
}) => {
  await page.goto("/dev/guard-check");
  await page.waitForSelector("html[data-hydrated]"); // not while React still compares the page with its HTML
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.innerHTML = `
      <button id="tiny" style="width:20px;height:20px;display:block;margin:40px" aria-label="Tiny"></button>
      <button style="width:20px;height:20px;display:block;margin:40px" class="hit-44" aria-label="Reaches"></button>
      <div role="status"><p aria-live="polite">Twice</p></div>
      <input aria-label="Amount" aria-invalid="true" style="width:100px;height:48px">`;
    document.querySelector("main")?.append(box);
  });
  expect(await smallTargets(page, "main")).toEqual([
    expect.stringContaining('20×20 narrow short: button "Tiny"'),
  ]);
  // Polled: the app's own watcher keeps a region that arrives filled quiet for a moment.
  await expect
    .poll(() => markupProblems(page))
    .toEqual([
      expect.stringContaining("a live region inside another"),
      expect.stringContaining('marked invalid with no message linked: input "Amount"'),
    ]);
  await page.goto("/dev/guard-check"); // a clean page for the guard's closing scan
});
