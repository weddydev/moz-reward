import { gzipSync } from "node:zlib";
import { type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { POUR } from "@/lib/motion/ingot";
import { VAULT } from "@/lib/motion/vault";
import { LONG_TASK_MS, medianFrameRate, throttleCpu } from "./support/cpu-throttle";
import { relay } from "./support/relay";
import { expect, test, testApiHeaders } from "./support/test";

// P1-15 celebrations on the production build (DESIGN §8.2, §8.4, §8.5): an approval while the app is open plays
// "points credited" from the stream (`/api/test/relay-realtime` does the worker's publish; no worker in E2E), an
// unseen approval plays on app open, and the server's `seen_at` makes each play once (a second tab, a reload).
// A filled ingot chains into "reward unlocked"; a tap skips; reduced motion shows the end state; opening a
// receipt prints it. Chunks ≤ 35 KB gzip; no long task over 65 ms under the calibrated 4× CPU (@perf); 60 fps
// (@fps). Screenshots at 320, 390 and 1440 (.artifacts/screens/P1-15).

test.use({ realtime: true });

const SHOP = "Brew & Bloom Café";
/** An approval under parallel workers can take seconds on a laptop. */
const SERVER_MS = 15_000;
/** A live resize across the desktop width, until the sheet and the dialog have swapped (Linux WebKit, KI-104). */
const SWAP_MS = 20_000;
/** The end-state limit for a played animation: Linux WebKit can draw ~1 frame a second after a load (KI-10). */
const END_MS = 15_000;

/** A shop with the sample programme (+100 gold a visit; milestones 25/50/75) and the user as a member. */
async function seedShop(
  request: APIRequestContext,
  userId: string,
  opts: { progressGold?: number; visits?: number; celebrate?: boolean; name?: string } = {},
): Promise<{ shopId: string; shopCode: string }> {
  const res = await request.post("/api/test/shop", {
    data: {
      status: "active",
      name: opts.name ?? SHOP,
      details: true,
      programme: "sample",
      memberUserId: userId,
      member: { purchaseCount: 3, progressGold: opts.progressGold ?? 100 },
      visits: opts.visits ?? 0,
      celebrate: opts.celebrate ?? false,
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { shopId: string; shopCode: string };
}

/** The owner approves one visit for the member (left unseen); returns the gold it came to. */
async function approveVisit(
  request: APIRequestContext,
  data: { shopId: string; userId: string; amountPence?: number; items?: string[] },
): Promise<{ gold: number; receiptNumber: number }> {
  const res = await request.post("/api/test/approve-visit", { data, headers: testApiHeaders() });
  expect(res.ok(), "approve-visit").toBe(true);
  return (await res.json()) as { gold: number; receiptNumber: number };
}

/** The host has finished `n` claims (each a server round trip): a moment that would open has opened. */
async function claimsDone(page: Page, n: number): Promise<void> {
  await expect
    .poll(
      async () => Number(await page.getByTestId("celebration-host").getAttribute("data-claims")),
      { timeout: SERVER_MS },
    )
    .toBeGreaterThanOrEqual(n);
}

const moment = (page: Page) => page.getByTestId("celebration");

/** Wholly inside the viewport (the moment's centrepiece is seen without scrolling, down to 320 × 640). */
async function expectInView(page: Page, target: ReturnType<Page["locator"]>): Promise<void> {
  const box = await target.boundingBox();
  const view = page.viewportSize();
  expect(box && view, "box and viewport").toBeTruthy();
  if (!box || !view) return;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
}

test("[P1-15] gold approved while the app is open plays from the stream, once; Done closes it", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wallet");
  await expect(page.getByTestId("realtime")).toHaveAttribute("data-realtime", "open");
  await claimsDone(page, 1);
  await expect(moment(page)).toHaveCount(0); // nothing unseen yet

  const { gold } = await approveVisit(page.request, {
    shopId,
    userId: me.userId,
    amountPence: 840,
    items: ["Flat white"],
  });
  expect(await relay(page.request, shopId)).toBeGreaterThanOrEqual(1);

  const m = moment(page);
  await expect(m).toBeVisible({ timeout: SERVER_MS });
  const dialog = page.getByRole("dialog", { name: "Gold added" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`${SHOP} · £8.40 purchase`);
  // The counting digits are hidden from assistive tech; a hidden copy carries the final number (CountUp).
  const goldLine = page.getByTestId("celebration-gold");
  await expect(goldLine.locator('[aria-hidden="true"]')).toHaveText(String(gold));
  await expect(goldLine.locator(".sr-only")).toHaveText(String(gold));
  await expect(goldLine).toContainText("gold");
  await expect(page.getByTestId("celebration-progress")).toHaveText(
    `${String(Math.floor(((100 + gold) * 100) / 1000))}% full · about ${String(Math.ceil((1000 - 100 - gold) / 100))} more visits`,
  );
  // Everything the animation shows is said once, politely.
  const live = page.getByTestId("celebration-live");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await expect(live).toContainText(`+${String(gold)} gold at ${SHOP}.`);
  // The pour: from the level before (100) to the new one, then done.
  await expect(m).toHaveAttribute("data-state", "poured");
  // An end state, not a timing (KI-10): the pour's timeline is src/lib/motion/ingot.test.ts.
  await expect(m.locator(".ingot-pour")).toHaveAttribute("data-ingot-state", "done", {
    timeout: END_MS,
  });
  await expect(m.getByTestId("reward-card")).toHaveCount(0);
  await expect(page.locator("dialog canvas.m-fx")).toHaveCount(1); // the moment's own particle canvas
  await expectInView(page, m.locator(".m-ingot"));
  await shoot("celebration-credit-390", { fullPage: false });
  await page.setViewportSize({ width: 320, height: 640 });
  await expectInView(page, m.locator(".m-ingot"));
  await shoot("celebration-credit-320", { fullPage: false });

  // Mark the heading, so a failure below says whether it was re-rendered away or focus went elsewhere.
  await page.locator("[data-route-content] h1").evaluate((h) => {
    h.setAttribute("data-probe", "");
  });
  await page.getByTestId("celebration-done").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("dialog canvas.m-fx")).toHaveCount(0);
  // Nothing opened the moment, so focus lands on the page's heading, not <body> (P1-D close QA MINOR 7).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const a = document.activeElement;
        const h1 = document.querySelector("[data-route-content] h1");
        if (a && a === h1) return "h1";
        const tag = a ? `<${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ""}>` : "none";
        const id = a?.getAttribute("data-testid") ?? a?.getAttribute("aria-label") ?? "";
        return `${tag} ${id} (h1 ${h1 ? (h1.hasAttribute("data-probe") ? "same node" : "re-rendered") : "gone"})`;
      }),
    )
    .toBe("h1");

  // Seen on the server: a reload claims nothing.
  await page.reload();
  await claimsDone(page, 1);
  await expect(moment(page)).toHaveCount(0);
});

test("[P1-15] an unseen approval plays on app open, in one tab only", async ({
  page,
  context,
  signInAs,
}) => {
  const me = await signInAs("customer");
  await seedShop(page.request, me.userId, { visits: 1, celebrate: true });
  const second = await context.newPage();
  // Two tabs open together: the server hands the moment to exactly one of them.
  await Promise.all([page.goto("/wallet"), second.goto("/wallet")]);
  await Promise.all([claimsDone(page, 1), claimsDone(second, 1)]);
  // The winner's moment arrives with its chunk, just after its claim.
  const shown = async (): Promise<number> =>
    (await moment(page).count()) + (await moment(second).count());
  await expect.poll(shown, { timeout: SERVER_MS }).toBe(1);
  await page.waitForTimeout(1_000);
  expect(await shown()).toBe(1);
  await second.close();
});

test("[P1-18] Escape closes a moment that opened by itself and focus lands on the page's heading", async ({
  page,
  signInAs,
}) => {
  // P1-D close QA MINOR 7: after Done/Escape focus was on <body>, so Tab restarted from the top of the document.
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId, { visits: 1, celebrate: true });
  await page.goto(`/shops/${shopId}`);
  await claimsDone(page, 1);
  await expect(moment(page)).toBeVisible({ timeout: SERVER_MS });
  await page.keyboard.press("Escape");
  await expect(moment(page)).toHaveCount(0);
  const heading = page.getByTestId("member-shop-name");
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAttribute("tabindex", "-1");
});

test("[P1-15] a filled ingot chains into the reward unlocked; reward chime state, card and text", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  await seedShop(page.request, me.userId, { progressGold: 950, visits: 1, celebrate: true });
  for (const [width, height] of [
    [390, 844],
    [320, 640],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    if (width !== 390) {
      // Each width needs its own unseen approval: a new shop and visit for the same member, seeded with no
      // page of ours open (an open page may claim it first, on a reconnect, and then be navigated away).
      await page.goto("about:blank");
      await seedShop(page.request, me.userId, { progressGold: 950, visits: 1, celebrate: true });
    }
    await page.goto("/wallet");
    const m = moment(page);
    await expect(m).toBeVisible({ timeout: SERVER_MS });
    await expect(m).toHaveAttribute("data-state", "unlocked", { timeout: 8_000 });
    await expect(page.getByTestId("celebration-progress")).toHaveText(
      /^Ingot filled · \d+% into the next one$/,
    );
    const card = m.getByTestId("reward-card");
    await expect(card).toContainText("Your reward is ready");
    await expectInView(page, m.locator(".m-ingot"));
    // The sample's milestones (25/50/75) were never reached, so they unlock with the main reward.
    await expect(card).toContainText(`Free coffee & cake and 3 more · ${SHOP}`);
    await expect(page.getByTestId("celebration-live")).toContainText("4 rewards unlocked.");
    await expect(m.getByTestId("gold-vault")).toHaveAttribute("data-unlocked", "");
    // Wait for the card's flip and the leaves to finish before the picture (the pour itself is skippable). The
    // card's Redeem button (P1-16) shimmers on a loop: endless animations aren't waited for.
    await expect
      .poll(() =>
        card.evaluate((el) =>
          el
            .getAnimations({ subtree: true })
            .every(
              (a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity,
            ),
        ),
      )
      .toBe(true);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await shoot(`celebration-reward-${String(width)}`, { fullPage: false });
    await page.getByTestId("celebration-done").click();
    await expect(m).toHaveCount(0);
  }
});

test("[P1-15] the reward card chaining in moves nothing: its place is held from the start (CLS ≤ 0.05)", async ({
  page,
  signInAs,
  browserName,
}) => {
  // P1-D close QA MAJOR: in the bottom sheet the card arriving 2.4 s after opening grew it upwards with no input
  // (CLS 0.215 at 390). The layout-shift API is Chromium's only.
  test.skip(browserName !== "chromium", "layout-shift entries are Chromium-only");
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[])
        if (!e.hadRecentInput) w.__cls += e.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  const me = await signInAs("customer");
  await seedShop(page.request, me.userId, { progressGold: 950, visits: 1, celebrate: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/wallet");
  const m = moment(page);
  await expect(m).toBeVisible({ timeout: SERVER_MS });
  const before = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  await expect(m).toHaveAttribute("data-state", "unlocked", { timeout: 8_000 });
  const card = m.getByTestId("reward-card");
  await expect(card).toContainText("Your reward is ready");
  await expect(m.getByTestId("reward-card-placeholder")).toHaveCount(0);
  await expect
    .poll(() =>
      card.evaluate((el) =>
        el
          .getAnimations({ subtree: true })
          .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      ),
    )
    .toBe(true);
  const during =
    (await page.evaluate(() => (window as unknown as { __cls: number }).__cls)) - before;
  expect(during, "layout shift while the moment played").toBeLessThanOrEqual(0.05);
});

test("[P1-15] a tap skips to the end state at once", async ({ page }) => {
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.getByTestId("demo-celebrate-reward").click();
  const m = moment(page);
  await expect(m).toBeAttached();
  type Bursts = {
    __mozFxBursts?: { list: () => Array<{ type: string; count: number }>; clear: () => void };
  };
  // The tap is dispatched in the page, in the same task that reads the state: a Playwright click waits for the
  // line to be stable, and on a loaded CI iPhone14 that wait outlasted the natural unlock (~1.6 s), whose coins
  // are then rightly there (CI 45962514589). The skip handler is a click, not pointerdown, so this is the tap.
  // It also waits for the dialog's open in the page (every 10 ms): `toBeVisible()` polls up to 1 s apart, and
  // the moment's timeline starts at the open (P2-16, CI 47594632866).
  const before = await m.evaluate(
    (el) =>
      new Promise<string | null>((resolve) => {
        const tap = (): void => {
          if (!el.closest("dialog")?.open) {
            setTimeout(tap, 10);
            return;
          }
          (window as unknown as Bursts).__mozFxBursts?.clear();
          const state = el.getAttribute("data-state");
          el.querySelector('[data-testid="celebration-gold"]')?.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true }),
          );
          resolve(state);
        };
        tap();
      }),
  );
  await expect(m).toBeVisible();
  expect(before, "the tap came before the unlock").not.toBe("unlocked");
  await expect(m).toHaveAttribute("data-state", "unlocked", { timeout: 1_000 });
  await expect(m.locator(".ingot-pour")).toHaveAttribute("data-ingot-state", "done", {
    timeout: 1_000,
  });
  await expect(m.getByTestId("celebration-gold")).toHaveText("+80 gold");
  // A skip before the unlock lands it quietly (P1-15 design LOW 13): no ingot coins, no card leaves, and no
  // unlock spark burst (FOLLOWUPS L100). The pour's own splash sparks may already have flown if the tap came
  // after they started, so a spark burst is allowed only at the splash's size.
  await page.waitForTimeout(500);
  const bursts = await page.evaluate(() =>
    ((window as unknown as Bursts).__mozFxBursts?.list() ?? [null]).map((b) =>
      b ? `${b.type}:${b.count}` : "no hook",
    ),
  );
  expect(POUR.splash.count).not.toBe(VAULT.unlock.sparks.count);
  expect(bursts.filter((b) => b !== `spark:${POUR.splash.count}`)).toEqual([]);
  // Done works at any point: closing never waits for an animation.
  await page.getByTestId("celebration-done").click();
  await expect(m).toHaveCount(0);
});

test("[P3-14] a friend's first visit: the bonus line and the reward card fit a 320 × 640 screen", async ({
  page,
  shoot,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.getByTestId("demo-celebrate-friend").click();
  const m = moment(page);
  await expect(m).toBeVisible();
  await m.click(); // skip to the end state
  await expect(m).toHaveAttribute("data-state", "unlocked", { timeout: 8_000 });
  await expect(m.getByTestId("celebration-friend-bonus")).toHaveText("+50 gold friend bonus");
  // Design review L6: the extra line sits in the short-screen layout; the reward card and Done still show whole.
  await expect(m.getByTestId("reward-card")).toBeVisible();
  await expectInView(page, m.getByTestId("reward-card"));
  await expectInView(page, page.getByTestId("celebration-done"));
  await shoot("celebration-friend-320", { fullPage: false });
});

test("[P1-15] reduced motion: the end state with short fades, no particles", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.getByTestId("demo-celebrate-reward").click();
  const m = moment(page);
  // The end state (the wait covers the moment's lazy chunk; speed is the @perf spec's job).
  await expect(m).toHaveAttribute("data-state", "unlocked");
  await expect(m.getByTestId("reward-card")).toBeVisible();
  // Every animation in the moment is a ≤ 150 ms fade (DESIGN §7.2); nothing was spawned on the canvas.
  const longest = await m.evaluate((el) =>
    Math.max(
      0,
      ...el
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => Number(a.effect?.getComputedTiming().duration ?? 0)),
    ),
  );
  expect(longest).toBeLessThanOrEqual(150);
  const live = await page.evaluate(() => {
    const w = window as unknown as { __mozFx?: { stats: () => { live: number } } };
    return w.__mozFx?.stats().live ?? -1;
  });
  expect(live).toBe(0);

  // The receipt under reduced motion: a fade only, the stamp still (no rise, wipe or press).
  await page.getByTestId("celebration-done").click();
  // Record each animate() call (a 150 ms fade can be over before a later read sees it).
  await page.evaluate(() => {
    const w = window as unknown as { __anims: { cls: string; props: string[] }[] };
    w.__anims = [];
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate")
      ?.value as typeof Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes, options) {
      const frames = Array.isArray(keyframes) ? keyframes : [];
      w.__anims.push({
        cls: String(this.getAttribute("class")),
        props: [...new Set(frames.flatMap((k) => Object.keys(k)))].filter(
          (p) => !["offset", "easing", "composite"].includes(p),
        ),
      });
      return original.call(this, keyframes, options);
    };
  });
  await page.getByTestId("demo-receipt").click();
  await expect(page.getByTestId("receipt-card")).toBeVisible();
  const calls = await page.evaluate(
    () => (window as unknown as { __anims: { cls: string; props: string[] }[] }).__anims,
  );
  const rm = {
    card: calls.filter((c) => /\bm-receipt\b/.test(c.cls)).map((c) => c.props),
    stamp: calls.filter((c) => c.cls.includes("m-receipt-stamp")).length,
  };
  expect(rm).toEqual({ card: [["opacity"]], stamp: 0 });
});

test("[P1-15] opening a receipt prints it (800 ms clip reveal and stamp); the dashboard print is 400 ms", async ({
  page,
  signInAs,
  shoot,
}) => {
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId, { visits: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shops/${shopId}`);
  await claimsDone(page, 1);
  await expect(moment(page)).toHaveCount(0); // a seeded history visit is already seen
  await page.getByTestId("shop-receipt-open").first().click();
  const sheet = page.getByRole("dialog", { name: "Receipt 1" });
  await expect(sheet).toBeVisible();
  const card = sheet.getByTestId("receipt-card");
  await expect(card).toContainText("Digital receipt — not a VAT invoice");
  await expect(card).toContainText(SHOP);
  await expect(card.getByTestId("receipt-number")).toHaveText("1");
  await expect(sheet.getByTestId("receipt-sheet-pdf")).toHaveAttribute(
    "data-href",
    /^\/api\/me\/receipts\/[0-9a-f-]+\/pdf$/,
  );
  // The animation itself (TESTING §7): the print's keyframes and timing, and the stamp's press.
  const timing = await card.evaluate((el) =>
    el.getAnimations().map((a) => {
      const effect = a.effect as KeyframeEffect;
      return {
        duration: effect.getComputedTiming().duration,
        delay: effect.getComputedTiming().delay,
        frames: effect.getKeyframes().map((k) => [k.transform, k.clipPath]),
      };
    }),
  );
  expect(timing[0]?.duration).toBe(800);
  expect(timing[0]?.delay).toBe(220); // after the sheet has risen (--dur-quiet)
  // Engines serialise the insets differently ("inset(0px 0px 100%)", "inset(0px)"): compare their values.
  const insets = (timing[0]?.frames ?? []).map(([transform, clip]) => [
    transform,
    String(clip).replace(/px/g, "").replace(/\s+/g, " "),
  ]);
  expect(insets[0]?.[0]).toBe("translateY(24px)");
  expect(insets[0]?.[1]).toMatch(/^inset\(0 0 100%( 0)?\)$/);
  expect(insets[1]?.[0]).toBe("none");
  expect(insets[1]?.[1]).toMatch(/^inset\(0( 0 0 0)?\)$/);
  const stamp = await card.locator(".m-receipt-stamp").evaluate((el) =>
    el.getAnimations().map((a) => ({
      duration: a.effect?.getComputedTiming().duration,
      delay: a.effect?.getComputedTiming().delay,
    })),
  );
  expect(stamp).toEqual([{ duration: 160, delay: 220 + 560 }]);
  await expect
    .poll(() =>
      card.evaluate((el) =>
        el.getAnimations({ subtree: true }).every((a) => a.playState === "finished"),
      ),
    )
    .toBe(true);
  await shoot("receipt-sheet-390", { fullPage: false });
  await page.setViewportSize({ width: 320, height: 640 });
  await shoot("receipt-sheet-320", { fullPage: false });

  // The dashboard's version (DESIGN §8.5): 400 ms and no stamp bounce (wired into the approve flow by P2-02).
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.getByTestId("demo-receipt-dashboard").click();
  const dash = page.getByTestId("receipt-card");
  const d = await dash.evaluate((el) => ({
    card: el.getAnimations().map((a) => a.effect?.getComputedTiming().duration),
    stamp: el.querySelector(".m-receipt-stamp")?.getAnimations().length ?? -1,
  }));
  expect(d).toEqual({ card: [400], stamp: 0 });
});

test("[P1-18] a receipt for a long shop name at 320: every word of the title fits its column and the card stays inside the sheet", async ({
  page,
  signInAs,
  shoot,
}) => {
  // P1-D close QA MINOR 6: "Extraordinarily" broke mid-word with no hyphen at 320 (`overflow-wrap: anywhere`
  // alone). The title steps down until its longest word fits, like the shop header's.
  const me = await signInAs("customer");
  const long = "The Extraordinarily Long-Named Neighbourhood Coffee House Ltd";
  const { shopId } = await seedShop(page.request, me.userId, { visits: 1, name: long });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/shops/${shopId}`);
  await claimsDone(page, 1);
  await page.getByTestId("shop-receipt-open").first().click();
  const card = page.getByRole("dialog", { name: "Receipt 1" }).getByTestId("receipt-card");
  const title = card.getByRole("heading", { name: long });
  await expect(title).toBeVisible();
  expect(await page.locator("html").getAttribute("lang")).toBe("en-GB");
  // Every word fits the title's column, so none breaks mid-word (Chromium has no hyphenation dictionary in every
  // build; the title steps down to fit instead, like the shop cover's). Measured unhyphenated, as in shop-page.
  const split = await title.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;hyphens:none";
    el.append(probe);
    const out = (el.firstChild?.textContent ?? "").split(/\s+/).filter((w) => {
      probe.textContent = w;
      return probe.getBoundingClientRect().width > el.clientWidth;
    });
    probe.remove();
    return { out, size: parseFloat(getComputedStyle(el).fontSize) };
  });
  expect(split.out, "words split at 320").toEqual([]);
  expect(split.size).toBeGreaterThanOrEqual(14);
  await expect
    .poll(() =>
      card.evaluate((el) =>
        el.getAnimations({ subtree: true }).every((a) => a.playState === "finished"),
      ),
    )
    .toBe(true);
  const fits = await card.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const t = el.querySelector("h3")?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollWidth <= window.innerWidth,
      title: !!t && t.right <= box.right + 0.5,
      card: box.right <= window.innerWidth + 0.5,
    };
  });
  expect(fits).toEqual({ page: true, title: true, card: true });
  await shoot("receipt-sheet-long-name-320", { fullPage: false });
});

test("[P1-15] the moment is its own chunk, ≤ 35 KB gzip, fetched at idle before any moment", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "one engine measures the shipped bytes");
  const scripts: Promise<{ moment: boolean; gzip: number }>[] = [];
  page.on("response", (res) => {
    const url = res.url();
    if (!url.includes("/_next/static/") || !url.endsWith(".js")) return;
    scripts.push(
      res
        .body()
        .then((b) => ({ moment: b.includes("celebration-done"), gzip: gzipSync(b).length })),
    );
  });
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  // The chunk comes from an idle callback with no timeout, which under load can fire after `networkidle` settles
  // (KI-49): wait until it has arrived. No tap happens, so it still arrives before any moment.
  let moment: { moment: boolean; gzip: number }[] = [];
  await expect
    .poll(
      async () => {
        moment = (await Promise.all(scripts)).filter((s) => s.moment);
        return moment.length;
      },
      { message: "the moment's chunk was preloaded", timeout: 10_000 },
    )
    .toBeGreaterThan(0);
  test.info().annotations.push({
    type: "celebration chunk (gzip bytes)",
    description: moment.map((s) => s.gzip).join(", "),
  });
  for (const s of moment) expect(s.gzip).toBeLessThanOrEqual(35 * 1024);
});

/**
 * The celebration (points credited → reward unlocked) under the calibrated 4× CPU throttle, from the tap on the
 * /dev/motion demo until every animation in the moment has finished. With `idleMs`, the page is then watched, still
 * throttled, at idle for up to that long (or until 1 s after the first AudioContext, when the caller counts them in
 * `__ctx`): `idle` lists the long tasks (start after the moment's end, duration) of that time.
 */
async function celebrationRun(page: Page, info: TestInfo, idleMs = 0) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __long: number[];
      __longAt: { start: number; ms: number }[];
      __loaf: string[];
    };
    w.__long = [];
    w.__longAt = [];
    w.__loaf = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        w.__long.push(e.duration);
        w.__longAt.push({ start: e.startTime, ms: e.duration });
      }
    }).observe({ type: "longtask", buffered: false });
    // KI-48's attribution for every frame over 50 ms: the script (invoker, function), its forced style + layout,
    // and the frame's own render step, so a CI sighting names its cause in the log (C-130, KI-133).
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as {
          duration: number;
          renderStart: number;
          styleAndLayoutStart: number;
          startTime: number;
          scripts: {
            invoker: string;
            invokerType: string;
            sourceFunctionName: string;
            sourceURL: string;
            duration: number;
            forcedStyleAndLayoutDuration: number;
          }[];
        }[]) {
          if (e.duration <= 50) continue;
          const end = e.startTime + e.duration;
          const sc = e.scripts
            .map(
              (x) =>
                `${x.invokerType}:${x.invoker} ${x.sourceFunctionName || "?"}@${x.sourceURL.split("/").pop() ?? ""} ${x.duration.toFixed(0)}/${x.forcedStyleAndLayoutDuration.toFixed(0)}`,
            )
            .join("; ");
          const render = e.renderStart ? end - e.renderStart : 0;
          const layout = e.styleAndLayoutStart ? end - e.styleAndLayoutStart : 0;
          w.__loaf.push(
            `${e.duration.toFixed(0)} ms (render ${render.toFixed(0)}, style+layout ${layout.toFixed(0)}): ${sc || "no script"}`,
          );
        }
      }).observe({ type: "long-animation-frame", buffered: false });
    } catch {
      // No LoAF in this engine: the long-task list alone.
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const { cdp } = await throttleCpu(page, info);
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.waitForLoadState("networkidle");
  // Measured from just before a real (trusted) tap, until the moment's animations and its particles have all
  // finished: the tap is the page's first gesture, so the sound's first AudioContext is part of what is measured.
  const measuring = page.evaluate(async () => {
    const w = window as unknown as { __long: number[]; __loaf: string[] };
    w.__long = [];
    w.__loaf = [];
    const times: number[] = [];
    const start = performance.now();
    let card: Element | null = null;
    while (times.length < 700 && performance.now() - start < 12_000) {
      times.push(await new Promise<number>(requestAnimationFrame));
      card ??= document.querySelector('[data-testid="celebration"] [data-testid="reward-card"]');
      if (
        card &&
        times.length > 10 &&
        !document.documentElement.hasAttribute("data-fx-live") &&
        // Infinite loops (the Redeem button's `m-flow` shimmer) never finish and aren't the moment: waiting for
        // them ran every sample to the 12 s cap, and the @fps median of 3 past the test's 30 s (scheduled 45988427357).
        card
          .getAnimations({ subtree: true })
          .every(
            (a) =>
              a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity,
          )
      )
        break;
    }
    return {
      times,
      rewarded: card !== null,
      long: [...w.__long],
      loaf: [...w.__loaf],
      end: performance.now(),
    };
  });
  await page.getByTestId("demo-celebrate-reward").click();
  const run = await measuring;
  const idle =
    idleMs > 0
      ? await page.evaluate(
          async ({ ms, end }) => {
            const w = window as unknown as {
              __longAt: { start: number; ms: number }[];
              __ctx?: { at: number }[];
            };
            // Up to `ms`, or 1 s after the first AudioContext was built when the caller counts them (`__ctx`).
            const built = (): boolean => {
              const at = w.__ctx?.[0]?.at;
              return at !== undefined && performance.now() - at > 1_000;
            };
            while (performance.now() - end < ms && !built())
              await new Promise(requestAnimationFrame);
            return w.__longAt
              .filter((t) => t.start >= end)
              .map((t) => ({ ...t, start: t.start - end }));
          },
          { ms: idleMs, end: run.end },
        )
      : [];
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const frames = run.times;
  // From the first frame after the chunk arrived (the dialog's first paint), the moment itself.
  const gaps = frames.slice(1).map((t, i) => t - (frames[i] ?? t));
  const sorted = [...gaps].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const fps = (1000 * gaps.length) / gaps.reduce((sum, g) => sum + g, 0);
  const longest = Math.max(0, ...run.long);
  info.annotations.push({
    type: "celebration frames",
    description: `${String(frames.length)} frames, ${fps.toFixed(1)} fps, p95 ${p95.toFixed(1)} ms, long tasks ${String(run.long.length)} (max ${longest.toFixed(0)} ms)`,
  });
  console.warn(
    `[celebration-trace] ${info.project.name} frames ${String(frames.length)} fps ${fps.toFixed(1)} p95 ${p95.toFixed(1)} long ${run.long.map((d) => d.toFixed(0)).join(",") || "0"}${run.loaf.length ? ` loaf ${run.loaf.join(" | ")}` : ""}`,
  );
  return { frames, rewarded: run.rewarded, fps, p95, longest, end: run.end, idle };
}

/**
 * This test only (human, 10 Dec 2026, option (b), DECISIONS 10 Dec "@perf allowance for the reward and celebration
 * moments"): the moment's opening frame is script-less render work, every part of it starting in one frame (the
 * dialog's `showModal()` restyle, 38–49 ms forced style + layout, KI-133); CI peaks 71 ms on pixel7 when the
 * runner's 4× throttle drifts. 74 ms for this test alone: `LONG_TASK_MS` (65) stays the limit everywhere else and
 * is not raised, and the 60 fps / p95 budgets don't move.
 */
const CELEBRATION_MOMENT_MS = 74;

test("[P1-15] the celebration plays under 4× CPU throttling with no long task over 74 ms @perf", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  // C-130 (P2-16): the moment's mount used to be one 47–88 ms task on CI: React's throttled Suspense reveal
  // committing the tree, then the Overlay's `showModal()`, whose inert page means a document-wide restyle (as
  // costly as a custom property set on <html>: ~17 ms for /dev/motion's 460 elements at the calibrated 4×) plus
  // the dialog's own first style and layout. The celebration now opens its dialog in the next frame
  // (`openOnFrame`), so the commit (~7–11 ms) and the restyle (~35–45 ms) are two tasks (KI-133).
  // The idle after the moment (KI-87, 27 Nov: a 229 ms task ~0.2 s after it ended, outside the moment's window):
  // the tap's sound unlock builds the first AudioContext once the moment releases its hold, at most 10 s after the
  // hold began (`BUILD_WAIT_MS`, sound.ts; ~6.6 s after the moment's end on the Mac). Since fix-qa-1212 that
  // constructor opens no output device (1–18 ms); the idle around it holds `LONG_TASK_MS` (P5-08 step H). Counted
  // from before any page script.
  await page.addInitScript(() => {
    const w = window as unknown as {
      __ctx: { at: number; ms: number; ctx: AudioContext }[];
      AudioContext?: typeof AudioContext;
    };
    w.__ctx = [];
    const Real = w.AudioContext;
    if (!Real) return;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        const t0 = performance.now();
        super(options);
        w.__ctx.push({ at: t0, ms: performance.now() - t0, ctx: this });
      }
    };
  });
  const IDLE_MS = 11_000;
  const run = await celebrationRun(page, test.info(), IDLE_MS);
  expect(run.rewarded, "the reward moment started").toBe(true);
  expect(run.frames.length).toBeGreaterThan(30);
  expect(run.longest).toBeLessThanOrEqual(CELEBRATION_MOMENT_MS);
  const ctx = await page.evaluate(() =>
    (window as unknown as { __ctx: { at: number; ms: number }[] }).__ctx.map((c) => ({
      at: c.at,
      ms: c.ms,
    })),
  );
  const first = ctx[0];
  const trace = `AudioContext ${first ? `built ${String(Math.round(first.at - run.end))} ms after the moment, constructor ${first.ms.toFixed(1)} ms` : "not built"}; idle long tasks ${JSON.stringify(run.idle.map((t) => `${String(Math.round(t.start))}+${String(Math.round(t.ms))}`))}`;
  test.info().annotations.push({ type: "after the moment", description: trace });
  console.warn(`[celebration-idle] ${test.info().project.name} ${trace}`);
  expect(first, "the tap's sound unlock built the first AudioContext").toBeDefined();
  expect(first?.ms ?? Infinity, "the constructor opens no output device").toBeLessThan(
    LONG_TASK_MS / 2,
  );
  expect(first?.at ?? Infinity, "built inside the watched idle").toBeLessThan(run.end + IDLE_MS);
  // Where the machine has no output device (CI's runners, the Linux browser container) the switch to the default
  // output is refused, that context is closed and a plain one built at once, paying the old cost (sound.spec's
  // shop-entry test): the idle is judged only where the switch landed, as a real device always has an output.
  const state = (): Promise<string> =>
    page.evaluate(
      () => (window as unknown as { __ctx: { ctx: AudioContext }[] }).__ctx[0]?.ctx.state ?? "none",
    );
  await expect.poll(state).toMatch(/^(running|closed)$/);
  if ((await state()) === "closed") {
    console.warn("[celebration-idle] no output device here: plain fallback, idle not judged");
    return;
  }
  expect(Math.max(0, ...run.idle.map((t) => t.ms)), trace).toBeLessThanOrEqual(LONG_TASK_MS);
});

test("[P1-15] the celebration holds 60 fps under 4× CPU throttling @fps", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  const m = await medianFrameRate(test.info(), () => celebrationRun(page, test.info()));
  expect(m.fps).toBeGreaterThanOrEqual(55);
  expect(m.p95).toBeLessThanOrEqual(20);
});

test("[P5-14] View receipt on the gold moment: the receipt takes the focus, with a name", async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  await approveVisit(page.request, { shopId, userId: me.userId, amountPence: 840 });
  await page.goto("/wallet");
  await expect(moment(page)).toBeVisible({ timeout: SERVER_MS });
  await page.getByTestId("celebration-receipt").click();
  const receipt = moment(page).getByRole("group", { name: "Receipt" });
  await expect(receipt).toBeFocused();
  await expect(receipt.getByTestId("receipt-card")).toBeVisible();
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    // Crossing the desktop width swaps the dialog for the sheet, which draws the receipt again (KI-279).
    // The page's own scroll, not `scrollIntoViewIfNeeded`: that waits for two still frames, which Linux WebKit may
    // not draw for 20 s after a resize (KI-10).
    await expect(async () => {
      await receipt.evaluate((el) => {
        el.scrollIntoView({ block: "nearest" });
      });
    }).toPass({ timeout: 20_000 });
    await expect(receipt.getByTestId("receipt-card")).toBeVisible();
    await shoot(`celebration-receipt-${String(width)}`, { fullPage: false });
  }
});

/**
 * How far the text's ink reaches below the bottom of its own box, in px (above 0 = cut off): text painted with
 * `background-clip: text` shows only inside the box, and a tight line height makes the box shorter than the letters.
 * The ink comes from the font itself (canvas metrics), so nothing has to be drawn.
 */
const inkBelowBox = (el: HTMLElement): number => {
  // A removed element has no box and no font: the numbers below would be the canvas default's (KI-503).
  if (!el.isConnected) throw new Error("the gold line was drawn again while it was measured");
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0";
  el.append(mark);
  const baseline = mark.getBoundingClientRect().bottom;
  mark.remove();
  const style = getComputedStyle(el);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return Number.NaN;
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const ink = ctx.measureText(el.textContent).actualBoundingBoxDescent;
  return baseline + ink - el.getBoundingClientRect().bottom;
};

test('[P5-14] the gold line is painted whole: the tail of the "g" in "+100 gold" is inside its box', async ({
  page,
  signInAs,
  shoot,
}) => {
  test.setTimeout(90_000);
  const me = await signInAs("customer");
  const { shopId } = await seedShop(page.request, me.userId);
  await approveVisit(page.request, { shopId, userId: me.userId, amountPence: 840 });
  await page.goto("/wallet");
  const line = page.getByTestId("celebration-gold");
  await expect(line).toBeVisible({ timeout: SERVER_MS });
  await expect(moment(page)).toHaveAttribute("data-state", "poured");
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    // Crossing the desktop width swaps the sheet for the dialog, which draws the line again (KI-503): measure the new one.
    await expect(page.locator("dialog", { has: line })).toHaveAttribute(
      "data-kind",
      width >= 1024 ? "modal" : "sheet",
      { timeout: SWAP_MS },
    );
    await expect(line).toBeVisible({ timeout: SERVER_MS });
    // The shine is the only thing that paints the text through its background; without it nothing could be cut.
    await expect(line).toHaveCSS("background-clip", "text");
    expect(await line.evaluate(inkBelowBox), `${String(width)} px`).toBeLessThanOrEqual(0);
    await shoot(`celebration-gold-line-${String(width)}`, { fullPage: false });
  }
});
