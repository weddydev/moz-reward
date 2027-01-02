import { mkdirSync } from "node:fs";
import path from "node:path";
import { type Locator, type Page } from "@playwright/test";
import { WIPE } from "@/lib/motion/wipe";
import {
  clearAnimations,
  describeAnimations,
  fromValue,
  heldCount,
  holdAnimations,
  recordAnimations,
  releaseHeld,
  scaleOf,
  started,
  toValue,
  type StartedAnimation,
} from "./support/animations";
import { LONG_TASK_MS, throttleCpu } from "./support/cpu-throttle";
import { judgeMainThread, type Judged, traceMainThread } from "./support/main-thread";
import { expect, test, testApiHeaders } from "./support/test";

/**
 * PD-08 card → shop gold wipe in the app (DESIGN §7.3; `src/lib/motion/wipe-stage.ts`): the metal circle from
 * the tap on the fixed stage, the shop content opening in the same circle (instead of the slide), the way back,
 * a back tap or browser back during the wipe, a slow network and reduced motion. Each run ends with nothing
 * left behind: no stage, no copy, no clip, scale, opacity or z-index on the page content. The frame-exact look
 * is the parity harness's (`/dev/molten` phone, tests/parity).
 */

async function seedShop(page: Page, userId: string, name = "Brew & Bloom Café"): Promise<string> {
  const res = await page.request.post("/api/test/shop", {
    data: {
      status: "active",
      name,
      programme: true,
      details: true,
      memberUserId: userId,
      member: { purchaseCount: 12, progressGold: 720, ingotsCompleted: 1, lastVisitDaysAgo: 2 },
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { shopId: string }).shopId;
}

/**
 * Counts, frame by frame for 8 s, what the wipe showed: the stage, a circle clip on the content, the copy, a sunk
 * Wallet (its content box, or its copy on the stage once the shop committed), and `gone`: frames in the metal's
 * first 600 ms after the tap that showed neither the Wallet nor its copy (the Wallet vanishing at once).
 */
/**
 * Frames drawn during the wipe (Chromium-only evidence, TESTING §7), and `gone`: frames with the Wallet gone
 * before the metal covered it, an upper bound (0) that holds on every engine, since fewer frames never break it.
 * What was started is read from the shared recorder (`wipeParts`).
 */
async function record(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __wipe: Record<string, number> };
    w.__wipe = { stage: 0, clip: 0, clone: 0, sunk: 0, gone: 0 };
    let tap = 0;
    document.addEventListener(
      "click",
      () => {
        tap = performance.now();
      },
      { capture: true, once: true },
    );
    const until = performance.now() + 8000;
    const tick = (): void => {
      const stage = document.querySelector<HTMLElement>(".m-wipe-stage");
      if (stage && !stage.hidden) w.__wipe.stage = (w.__wipe.stage ?? 0) + 1;
      const clones = [...document.querySelectorAll<HTMLElement>("[data-wipe-clone]")];
      if (clones.length > 0) w.__wipe.clone = (w.__wipe.clone ?? 0) + 1;
      const content = [...document.querySelectorAll<HTMLElement>("[data-route-content]")].pop();
      const wallet = content?.querySelector('[data-testid="wallet-card"]') ? content : null;
      if (content) {
        const cs = getComputedStyle(content);
        if (cs.clipPath.startsWith("circle")) w.__wipe.clip = (w.__wipe.clip ?? 0) + 1;
      }
      // The content box (the Wallet sinking, or rising again on the way back while its loading cover shows) or a
      // stage copy of the Wallet sinking on.
      // Every route content, not only the last: during the swap the old page and the new one can both be in.
      const contents = [...document.querySelectorAll<HTMLElement>("[data-route-content]")];
      const sunk = [...contents, ...clones].some((el) => getComputedStyle(el).transform !== "none");
      if (sunk) w.__wipe.sunk = (w.__wipe.sunk ?? 0) + 1;
      if (tap && performance.now() - tap < 600 && !wallet && clones.length === 0) {
        w.__wipe.gone = (w.__wipe.gone ?? 0) + 1;
      }
      if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const seen = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => (window as unknown as { __wipe: Record<string, number> }).__wipe);

const kf = (a: StartedAnimation, prop: string, end: "from" | "to"): string =>
  String((end === "from" ? fromValue(a, prop) : toValue(a, prop)) ?? "");
/** A circle clip that opens from nothing (`circle(0px at …)` → a full circle), or closes to nothing. */
const opensCircle = (a: StartedAnimation): boolean =>
  /^circle\(0(px)?\s/.test(kf(a, "clipPath", "from")) &&
  !/^circle\(0(px)?\s/.test(kf(a, "clipPath", "to"));
const closesCircle = (a: StartedAnimation): boolean =>
  /^circle\(0(px)?\s/.test(kf(a, "clipPath", "to")) &&
  !/^circle\(0(px)?\s/.test(kf(a, "clipPath", "from"));
const near = (v: number, target: number): boolean => Math.abs(v - target) < 0.001;
/** Scale 1 → .92 (the Wallet sinking, WIPE.walletScale) or .92 → 1 (rising back). */
const sinks = (a: StartedAnimation): boolean =>
  near(scaleOf(kf(a, "transform", "from")), 1) && near(scaleOf(kf(a, "transform", "to")), 0.92);
const rises = (a: StartedAnimation): boolean =>
  near(scaleOf(kf(a, "transform", "from")), 0.92) && near(scaleOf(kf(a, "transform", "to")), 1);

/**
 * The wipe's parts started since the last `clearAnimations` (DESIGN §7.3, `WIPE` in src/lib/motion/wipe.ts): the
 * metal circle on the stage, the shop opening in its circle, the Wallet (or its stage copy) sinking, the shop's
 * copy closing on the way back and the Wallet rising back. Read from the `animate()` calls, so a Linux WebKit
 * that draws no frame of them still proves they were started (KI-59).
 */
async function wipeParts(page: Page): Promise<{
  metal: StartedAnimation[];
  open: StartedAnimation[];
  sink: StartedAnimation[];
  close: StartedAnimation[];
  rise: StartedAnimation[];
  log: string;
}> {
  const metal = await started(page, ".m-wipe-stage > .m-wipe");
  const content = await started(page, "[data-route-content]");
  const copies = await started(page, "[data-wipe-clone]");
  return {
    metal: metal.filter(opensCircle),
    open: content.filter(opensCircle),
    sink: [...content, ...copies].filter(sinks),
    close: copies.filter(closesCircle),
    rise: content.filter(rises),
    log: describeAnimations([...metal, ...content, ...copies]),
  };
}

/** Nothing of the wipe is left: the stage hidden and empty, the content box plain. */
async function settled(page: Page): Promise<void> {
  // Given back by the commit itself, so first and at once: an abandoned wipe (5 s after the press) heals a page left
  // hidden or inert, and a later look would pass on that.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const c = [...document.querySelectorAll<HTMLElement>("[data-route-content]")].pop();
          return c ? { inert: c.inert, opacity: c.style.opacity } : null;
        }),
      { timeout: 1_000, message: "the page is live and shown" },
    )
    .toEqual({ inert: false, opacity: "" });
  await expect(page.getByTestId("wipe-stage")).toBeHidden();
  await expect(page.locator("[data-wipe-clone]")).toHaveCount(0);
  // Drawn end state: the rise back may wait seconds for a frame on a busy Linux WebKit (KI-10), so 15 s.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const c = [...document.querySelectorAll<HTMLElement>("[data-route-content]")].pop();
          if (!c) return "no content";
          const cs = getComputedStyle(c);
          return [
            cs.clipPath,
            cs.transform,
            cs.opacity,
            c.style.zIndex,
            c.style.background,
            c.style.opacity,
            c.style.minHeight,
            c.inert,
            c.getAnimations().length,
          ].join("|");
        }),
      { timeout: 15_000 },
    )
    .toBe("none|none|1|||||false|0");
}

const hydrated = (page: Page) =>
  page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");
const card = (page: Page) => page.getByTestId("wallet-card").first();

/** Opens a page that plays the wipe, its code loaded (P5-14): a tap before that gives the normal slide, by design. */
async function openPage(
  page: Page,
  path: string,
  options?: Parameters<Page["goto"]>[1],
): Promise<void> {
  await page.goto(path, options);
  await expect(page.getByTestId("wipe-stage")).toHaveAttribute("data-ready", "");
}

test.describe("[PD-08] gold wipe: Wallet card → shop and back", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
  });

  test("[PD-08] a card tap pours the metal from the tap, the shop opens in the circle, back closes it onto the button", async ({
    page,
    signInAs,
    browserName,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    await record(page);
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café");
    await settled(page);
    // Started (every engine), with the reference's timing (WIPE): the metal circle from the tap (620 ms), the shop
    // opening in its circle (620 ms, after the 110 ms shop delay at most, held closed before it starts) and the
    // Wallet sinking to .92 (600 ms) or its stage copy sinking on.
    const into = await wipeParts(page);
    expect(into.metal.length, `the metal circle poured:\n${into.log}`).toBe(1);
    expect(into.metal[0]?.timing.duration, into.log).toBe(620);
    expect(into.metal[0]?.timing.easing.replace(/\s/g, ""), into.log).toBe(
      "cubic-bezier(0.65,0,0.35,1)",
    );
    expect(into.open.length, `the shop opened in a circle:\n${into.log}`).toBe(1);
    expect(into.open[0]?.timing, into.log).toMatchObject({ duration: 620, fill: "backwards" });
    expect(into.open[0]?.timing.delay ?? -1, into.log).toBeLessThanOrEqual(110);
    expect(into.sink.length, `the wallet sank:\n${into.log}`).toBeGreaterThan(0);
    for (const a of into.sink) expect(a.timing.duration, into.log).toBe(600);
    // Drawn (Chromium only): frames showed the stage, the circle and the sinking.
    const frames = await seen(page);
    if (browserName === "chromium") {
      expect(frames.stage, "frames drawn with the metal stage").toBeGreaterThan(0);
      expect(frames.clip, "frames drawn with the shop in a circle").toBeGreaterThan(0);
      expect(frames.sunk, "frames drawn with the wallet sunk").toBeGreaterThan(0);
    }
    // However fast the shop commits (a frame or two on a fast phone), the Wallet never just vanishes under the
    // opening metal: its copy sinks on on the stage (PD-11). An upper bound: every engine.
    expect(frames.gone, "frames with the Wallet gone before the metal covered it").toBe(0);
    // The area line rises with the content; the page's own parts are marked for it.
    await expect(page.locator("[data-rise]").first()).toBeAttached();

    await record(page);
    await clearAnimations(page);
    await page.getByTestId("shop-back").click();
    await expect(page).toHaveURL("/wallet");
    await expect(card(page)).toBeVisible();
    await settled(page);
    // Started: a copy of the shop closing its circle over the Wallet (520 ms), the Wallet rising from .92.
    const back = await wipeParts(page);
    expect(back.close.length, `a copy of the shop closed over the wallet:\n${back.log}`).toBe(1);
    expect(back.close[0]?.timing.duration, back.log).toBe(520);
    expect(back.rise.length, `the wallet came back from the sunk state:\n${back.log}`).toBe(1);
    expect(back.rise[0]?.timing, back.log).toMatchObject({ duration: 520, fill: "backwards" });
    if (browserName === "chromium") {
      const drawn = await seen(page);
      expect(drawn.clone, "frames drawn with the closing copy").toBeGreaterThan(0);
      expect(drawn.sunk, "frames drawn with the wallet rising").toBeGreaterThan(0);
    }
  });

  test("[PD-11] the shop's mini vault bar fills from empty in the wipe (420 ms in, 900 ms) and rests at the member's gold (C-80)", async ({
    page,
    signInAs,
    browserName,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    // Drawn, frame by frame (Chromium-only evidence): the bar's scaleX.
    await page.evaluate(() => {
      const w = window as unknown as { __barScales: number[] };
      w.__barScales = [];
      const until = performance.now() + 6000;
      const tick = (): void => {
        const bar = document.querySelector<HTMLElement>(
          '[data-testid="mini-vault"] [data-wipe-bar]',
        );
        if (bar) w.__barScales.push(new DOMMatrix(getComputedStyle(bar).transform).a);
        if (performance.now() < until) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await expect(page.getByTestId("mini-vault")).toContainText("720 / 1,000");
    await settled(page);
    // Started (every engine; read from the `animate()` call, not from frames: Linux WebKit can draw none for the
    // whole fill, KI-10, CI 45588327123).
    const fills = await started(page, '[data-testid="mini-vault"] [data-wipe-bar]');
    const log = describeAnimations(fills);
    expect(fills.length, `the wipe filled the bar:\n${log}`).toBe(1);
    const fill = fills[0];
    // The delay counts from the tap, so what is left of the 420 ms when the shop commits; the length is 900.
    expect(fill?.timing.duration, log).toBe(900);
    expect(fill?.timing.delay ?? -1, log).toBeLessThanOrEqual(420);
    // It starts empty and is held empty until its delay ends (the fill `backwards`), whatever frames get drawn.
    expect(fill ? fromValue(fill, "transform") : null, `the fill starts empty:\n${log}`).toBe(
      "scaleX(0)",
    );
    expect(["backwards", "both"], `held empty before it starts:\n${log}`).toContain(
      fill?.timing.fill,
    );
    // Drawn (Chromium only): Linux WebKit's first drawn frame may already be mid-fill (KI-10).
    if (browserName === "chromium") {
      const scales = await page.evaluate(
        () => (window as unknown as { __barScales: number[] }).__barScales,
      );
      expect(Math.min(...scales), "the bar was drawn empty first").toBeLessThan(0.05);
    }
    // It rests at 720 / 1,000 once its fill ends (after the circle's).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="mini-vault"] [data-wipe-bar]',
          );
          return el && el.getAnimations().length === 0
            ? new DOMMatrix(getComputedStyle(el).transform).a
            : -1;
        }),
      )
      .toBeCloseTo(0.72, 2);
    await expect(
      page.getByRole("progressbar", { name: /Gold Vault: 720 \/ 1,000/ }),
    ).toHaveAttribute("aria-valuenow", "720");
  });

  test("[P5-14] the shop's page comes 2 s after the tap (a slow phone): its bar still fills from empty, once (KI-508)", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    await hydrated(page);
    await page.waitForLoadState("networkidle"); // the card's prefetched loading cover is in
    await page.route(`**/shops/${shopId}*`, async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue().catch(() => undefined);
    });
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page.getByTestId("mini-vault")).toContainText("720 / 1,000");
    const fills = await started(page, '[data-testid="mini-vault"] [data-wipe-bar]');
    const log = describeAnimations(fills);
    expect(fills.length, `the bar filled once:\n${log}`).toBe(1);
    const [fill] = fills;
    expect(fill?.timing, log).toMatchObject({ duration: 900, delay: 0, fill: "backwards" });
    expect(fill ? fromValue(fill, "transform") : null, log).toBe("scaleX(0)");
    await settled(page);
  });

  test("[PD-08] back during the wipe and browser back during the wipe both land on a clean Wallet", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await openPage(page, "/wallet");
    await card(page).click({ position: { x: 60, y: 24 } });
    // The cover's back button is there as soon as the loading cover commits, while the circle still opens.
    await page.getByTestId("shop-back").click();
    await expect(page).toHaveURL("/wallet");
    await expect(card(page)).toBeVisible();
    await settled(page);

    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await page.goBack();
    await expect(page).toHaveURL("/wallet");
    await expect(card(page)).toBeVisible();
    await settled(page);
  });

  test("[PD-08] leaving for another page mid-wipe (a dock tab while the shop is slow): the metal goes at once, nothing stays sunk", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await page.route(`**/shops/${shopId}*`, async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue().catch(() => undefined);
    });
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page.getByTestId("wipe-stage")).toBeVisible();
    // Under the metal the Wallet takes no taps; the dock does.
    await expect
      .poll(() =>
        page.evaluate(
          () => [...document.querySelectorAll<HTMLElement>("[data-route-content]")].pop()?.inert,
        ),
      )
      .toBe(true);
    await page.getByRole("link", { name: "Me" }).click();
    await expect(page).toHaveURL("/me");
    // The page that committed settled it: the stage's fade-out began well inside the 5 s fallback. The fade's own
    // end is the engine's time (Linux WebKit may take seconds, KI-312), so the hidden end state gets the usual limit.
    await expect
      .poll(
        async () =>
          (await started(page, '[data-testid="wipe-stage"]')).some(
            (a) => Number(fromValue(a, "opacity")) === 1 && Number(toValue(a, "opacity")) === 0,
          ),
        { timeout: 1_000 },
      )
      .toBe(true);
    await expect(page.getByTestId("wipe-stage")).toBeHidden();
    await settled(page);
  });

  test("[PD-11] reduced motion switched on mid-wipe lands it at once: no metal, no circle left (FOLLOWUPS L8)", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    // Hold the arriving shop's opening at its first frame, whatever the machine's speed: each animation started
    // on its content is paused at the `animate()` call, so the switch lands mid-wipe for sure, and only the
    // switch can end it (a frame-driven scan could miss the whole opening on a starved Linux WebKit, KI-10).
    await holdAnimations(page, "[data-route-content]", `/shops/${shopId}`);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await expect
      .poll(() => heldCount(page), { message: "the shop's opening is held" })
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-reduce-motion", "true");
    });
    await expect(page.getByTestId("wipe-stage")).toBeHidden({ timeout: 1_000 });
    // Let go of what this test froze: an animation paused at 0 ms (a content rise caught before its first tick)
    // keeps its "from" frame even at reduced motion's 0.001 ms, which no real page can reach, and the guard's
    // axe scan read the half-shown page as low contrast (CI 45576974690, iphone14; KI-58).
    await releaseHeld(page);
    await settled(page);
    // The page has fully arrived: its streamed status row is in and shown (a part that streams in under reduced
    // motion still takes its ≤ 150 ms fade, and one landing after the test ended faded under the axe scan).
    await expect(page.getByTestId("shop-status")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          // The badge and every box above it fully shown (no fade left on the way up).
          for (
            let el = document.querySelector("[data-testid=shop-status]");
            el;
            el = el.parentElement
          )
            if (getComputedStyle(el).opacity !== "1") return false;
          return true;
        }),
      )
      .toBe(true);
  });

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`[P5-14] back on the Wallet, the card that was opened has the focus and is on screen, also from a folded stack (motion: ${reducedMotion})`, async ({
      page,
      signInAs,
    }) => {
      await page.emulateMedia({ reducedMotion });
      const me = await signInAs("customer");
      for (const n of [1, 2, 3, 4, 5]) await seedShop(page, me.userId, `Focus Café ${String(n)}`);
      await openPage(page, "/wallet");
      // On a phone the fifth card starts folded. Waited for, not asked once: a slow page has no button yet (P5-14).
      if ((page.viewportSize()?.width ?? 0) < 768) {
        const more = page.getByTestId("wallet-show-all");
        await more.click();
        await expect(more).toHaveAttribute("aria-expanded", "true");
      }
      const last = page.getByTestId("wallet-card").last();
      const href = (await last.getAttribute("href")) ?? "";
      const opened = page.locator(`a[data-testid="wallet-card"][href="${href}"]`);
      for (const way of ["the back link", "browser back"]) {
        await opened.click({ position: { x: 60, y: 24 } });
        await expect(page).toHaveURL(href);
        await expect(page.getByTestId("member-shop-name")).toHaveText(/^Focus Café/);
        await settled(page);
        if (way === "browser back") await page.goBack();
        else await page.getByTestId("shop-back").click();
        await expect(page).toHaveURL("/wallet");
        await expect(opened, way).toBeFocused();
        await settled(page);
        await expect(opened, way).toBeInViewport();
        // A tap leaves no focus ring behind.
        expect(await opened.evaluate((el) => el.matches(":focus-visible")), way).toBe(false);
      }
      // The keyboard carries on from the card, and coming back by keyboard shows the ring on it.
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(href);
      await expect(page.getByTestId("member-shop-name")).toHaveText(/^Focus Café/);
      await settled(page);
      await page.getByTestId("shop-back").focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL("/wallet");
      await expect(opened).toBeFocused();
      await settled(page);
      await expect(opened).toBeInViewport();
      expect(await opened.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      await expect(opened).toHaveCSS("outline-style", "solid");
      await expect(opened).toHaveCSS("outline-width", "2px");
    });
  }

  test("[PD-08] slow network: the metal holds over the Wallet until the shop commits, then opens", async ({
    page,
    signInAs,
    browserName,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    // Everything for the shop page is slow, the prefetch too, so nothing can commit early (1.8 s: past the
    // circle's 620 ms, well inside the 5 s after which an untaken wipe is abandoned).
    await page.route(`**/shops/${shopId}*`, async (route) => {
      await new Promise((r) => setTimeout(r, 1800));
      await route.continue();
    });
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await expect(card(page)).toBeVisible();
    await record(page);
    // Every engine: the stage is never hidden while the Wallet is still the page (it holds until the shop
    // commits), watched on the stage's `hidden` attribute, not on frames.
    await page.getByTestId("wipe-stage").evaluate((stage) => {
      const w = window as unknown as { __hiddenOn: string[] };
      w.__hiddenOn = [];
      new MutationObserver((records) => {
        for (const r of records)
          if (r.oldValue === null && (stage as HTMLElement).hidden)
            w.__hiddenOn.push(location.pathname);
      }).observe(stage, { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
    });
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    // Started at once: the metal circle (620 ms), while the Wallet is still the page.
    await expect
      .poll(async () => (await wipeParts(page)).metal.length, {
        message: "the metal circle poured",
      })
      .toBe(1);
    expect(new URL(page.url()).pathname).toBe("/wallet");
    await expect(page.getByTestId("wipe-stage")).toBeVisible();
    // Drawn (Chromium only): the circle has run its 620 ms and the stage still shows over the Wallet.
    if (browserName === "chromium")
      await expect
        .poll(() =>
          page.evaluate(() => {
            const metal = document.querySelector(".m-wipe-stage > .m-wipe")?.getAnimations()[0];
            return metal?.playState === "finished" && location.pathname === "/wallet";
          }),
        )
        .toBe(true);
    await expect(page).toHaveURL(`/shops/${shopId}`, { timeout: 15_000 });
    await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café", {
      timeout: 15_000,
    });
    await settled(page);
    expect(
      await page.evaluate(() => (window as unknown as { __hiddenOn: string[] }).__hiddenOn),
      "where the stage was hidden: never on the Wallet",
    ).not.toContain("/wallet");
    const parts = await wipeParts(page);
    expect(
      parts.open.length,
      `the shop opened in the circle once it committed:\n${parts.log}`,
    ).toBe(1);
    if (browserName === "chromium")
      expect((await seen(page)).clip, "frames drawn with the shop in a circle").toBeGreaterThan(0);
  });

  test("[P5-14] back to a card far down: the page scrolls to it under the closing copy, which covers the header's place too", async ({
    page,
    signInAs,
  }, testInfo) => {
    const me = await signInAs("customer");
    for (let i = 1; i <= 7; i++) await seedShop(page, me.userId, `Shop number ${String(i)}`);
    // The close is held below to look at it: its safety net (`wipeBack`'s guard) would end it after a second.
    await page.addInitScript((guardMs: number) => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = ((f: TimerHandler, ms?: number, ...a: unknown[]) =>
        ms === guardMs ? 0 : real(f, ms, ...a)) as typeof window.setTimeout;
    }, WIPE.back.ms + 500);
    await recordAnimations(page);
    await page.goto("/wallet");
    // On a phone the cards after the fourth start folded.
    const more = page.getByTestId("wallet-show-all");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    const cards = page.getByTestId("wallet-card");
    await expect(cards).toHaveCount(7);
    const far = cards.last();
    const shop = (await far.getAttribute("href")) ?? "";
    await far.click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(shop);
    await expect(page.getByTestId("shop-back")).toBeVisible();
    await settled(page);

    /** Where things are on the screen: the page's own header before the press, the stage and its copies after. */
    const places = (): Promise<
      Record<"header" | "stage" | "copy" | "copiedHeader", number[] | null>
    > =>
      page.evaluate(() => {
        const box = (el: Element | null | undefined): number[] | null => {
          const r = el?.getBoundingClientRect();
          return r ? [r.left, r.top, r.width, r.height].map(Math.round) : null;
        };
        return {
          header: box(document.getElementById("main")?.previousElementSibling),
          stage: box(document.querySelector(".m-wipe-stage")),
          copy: box(document.querySelector("[data-wipe-clone]")),
          copiedHeader: box(document.querySelector("[data-wipe-clone] > header")),
        };
      });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    const before = await places();
    expect(before.header?.[1], "the header is on the screen at the press").toBe(0);
    await holdAnimations(page, ".m-wipe-stage", shop);
    await page.getByTestId("shop-back").click();
    await expect(page).toHaveURL("/wallet");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    const dir = path.join(".artifacts", "screens", "P5-14");
    mkdirSync(dir, { recursive: true });
    for (const at of [0, 200, 300]) {
      await page.evaluate((t) => {
        for (const a of document.querySelector("[data-wipe-clone]")?.getAnimations() ?? [])
          a.currentTime = t;
      }, at);
      await page.screenshot({
        path: path.join(dir, `back-far-${String(at)}-${testInfo.project.name}.png`),
      });
    }
    // The screen from its very top, the shop's header where it was, the shop itself not moved by the scroll.
    const after = await places();
    expect(after.stage?.[1]).toBe(0);
    expect(after.copiedHeader).toEqual(before.header);
    expect(after.copy?.[1]).toBe(before.header?.[3]);
    await releaseHeld(page);
    await settled(page);
  });

  test("[PD-08] slow way back: the hidden shop can't be tapped while the Wallet is on its way", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    // The Wallet is slow, its prefetch from the shop page too, so nothing commits early: every Wallet request
    // waits until 3 s after the tap (past the closing copy's 520 ms, inside the 5 s abandon window). Timed from
    // the tap, not from the request: a prefetch at the shop's load under a busy parallel run used to come back
    // before the check (KI-56).
    let tap = (): void => {};
    const tapped = new Promise<void>((r) => {
      tap = r;
    });
    await page.route("**/wallet*", async (route) => {
      await tapped;
      await new Promise((r) => setTimeout(r, 3000));
      await route.continue().catch(() => undefined);
    });
    await openPage(page, `/shops/${shopId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café");
    tap();
    await page.getByTestId("shop-back").click();
    // The copy has closed and the stage is gone; the shop is still the page, invisible (code review MED-1).
    await expect(page.getByTestId("wipe-stage")).toBeHidden({ timeout: 2_000 });
    expect(new URL(page.url()).pathname).toBe(`/shops/${shopId}`);
    const shop = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-route-content]");
      return { opacity: el?.style.opacity, inert: el?.inert };
    });
    expect(shop).toEqual({ opacity: "0", inert: true });
    await expect(page).toHaveURL("/wallet", { timeout: 15_000 });
    await settled(page);
    expect(
      await page.evaluate(() => document.querySelector<HTMLElement>("[data-route-content]")?.inert),
      "the Wallet is live again",
    ).toBe(false);
  });

  for (const way of ["double press", "tap lower down", "keyboard"] as const)
    test(`[PD-08] (P5-A close) way back, ${way} before the first frame: the covered shop takes no input, the circle closes once`, async ({
      page,
      signInAs,
      context,
    }) => {
      const me = await signInAs("customer");
      const shopId = await seedShop(page, me.userId);
      await recordAnimations(page);
      // The Wallet can't commit for 3 s after the press: what happens under the cover is all that happens.
      let press = (): void => {};
      const pressed = new Promise<void>((r) => {
        press = r;
      });
      await page.route("**/wallet*", async (route) => {
        await pressed;
        await new Promise((r) => setTimeout(r, 3000));
        await route.continue().catch(() => undefined);
      });
      let opened = 0;
      context.on("page", () => {
        opened++;
      });
      await openPage(page, `/shops/${shopId}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café");
      const back = page.getByTestId("shop-back");
      const directions = page.getByRole("link", { name: /directions/i }).first();
      await expect(directions).toBeAttached();
      await clearAnimations(page);
      await page.evaluate(() => {
        const copies: string[] = [];
        (window as unknown as { __copies: string[] }).__copies = copies;
        new MutationObserver((records) => {
          for (const n of records.flatMap((r) => [...r.addedNodes]))
            if (n instanceof HTMLElement && n.matches("[data-wipe-clone]"))
              copies.push(n.style.opacity);
        }).observe(document.querySelector(".m-wipe-stage")!, { childList: true });
      });
      press();
      // No frame may come between the two inputs, whatever the machine does: hold the frames back, then let them go.
      await page.evaluate(() => {
        const w = window as unknown as { __release: () => void };
        const raf = window.requestAnimationFrame.bind(window);
        const cancel = window.cancelAnimationFrame.bind(window);
        const held = new Map<number, FrameRequestCallback>();
        let id = 1e9;
        // The cover's own net without frames (`LAND_MS`, 250 ms) too, or a slow machine makes the page inert first.
        const set = window.setTimeout.bind(window);
        const clear = window.clearTimeout.bind(window);
        const timers = new Map<number, () => void>();
        window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          if (ms !== 250 || typeof fn !== "function") return set(fn, ms, ...args);
          timers.set(++id, () => {
            (fn as (...a: unknown[]) => void)(...args);
          });
          return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = (n) => {
          if (typeof n !== "number" || !timers.delete(n)) clear(n);
        };
        window.requestAnimationFrame = (cb) => {
          held.set(++id, cb);
          return id;
        };
        // A held callback can be cancelled like any other, also once it is let go.
        window.cancelAnimationFrame = (n) => {
          if (!held.delete(n)) cancel(n);
        };
        w.__release = () => {
          window.requestAnimationFrame = raf;
          window.setTimeout = set;
          for (const n of timers.keys())
            set(() => {
              const fn = timers.get(n);
              timers.delete(n);
              fn?.();
            }, 250);
          for (const n of held.keys())
            raf((t) => {
              const cb = held.get(n);
              held.delete(n);
              cb?.(t);
            });
        };
      });
      if (way === "keyboard") {
        await back.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        const focus = await page.evaluate(() => {
          const a = document.activeElement;
          return a?.closest("[data-route-content]") ? a.outerHTML.slice(0, 200) : "outside";
        });
        expect(focus, "focus after Enter, Enter, Tab").toBe("outside");
      } else {
        // Straight to the element under the finger: a locator's own click waits for frames.
        const tap = async (target: Locator): Promise<void> => {
          const at = await target.evaluate((el) => {
            el.scrollIntoView({ block: "nearest" });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          await page.mouse.click(at.x, at.y);
        };
        await tap(back);
        await tap(way === "double press" ? back : directions);
      }
      // Read from a record of every copy put on the stage: the close may be over by now on a busy machine.
      expect(
        await page.evaluate(() => (window as unknown as { __copies: string[] }).__copies),
        "one closing copy, and it shows",
      ).toEqual([""]);
      await page.evaluate(() => {
        (window as unknown as { __release: () => void }).__release();
      });
      const { close, log } = await wipeParts(page);
      expect(close, log).toHaveLength(1);
      await expect(page.locator("[data-route-content]").last()).toHaveJSProperty("inert", true);
      await expect(page).toHaveURL("/wallet", { timeout: 15_000 });
      await settled(page);
      expect(opened, "no map opened").toBe(0);
      // Live again: the way in works, and so does the browser's own back.
      await card(page).click();
      await expect(page).toHaveURL(`/shops/${shopId}`);
      await page.goBack();
      await expect(page).toHaveURL("/wallet");
      await settled(page);
    });

  test("[PD-08] (P1-C close) way back on a frozen timeline: the closing copy still leaves the stage on time", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    // As above: the Wallet can't commit for 3 s after the tap.
    let tap = (): void => {};
    const tapped = new Promise<void>((r) => {
      tap = r;
    });
    await page.route("**/wallet*", async (route) => {
      await tapped;
      await new Promise((r) => setTimeout(r, 3000));
      await route.continue().catch(() => undefined);
    });
    await openPage(page, `/shops/${shopId}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café");
    tap();
    await page.getByTestId("shop-back").click();
    // A page that draws no frames (Linux WebKit after a load, KI-10; a throttled phone) never finishes the close:
    // pausing it stands in for that. A timer still takes the stage down, so nothing waits on frames.
    const paused = await page.evaluate(() => {
      const anims =
        document.querySelector("[data-testid='wipe-stage']")?.getAnimations({ subtree: true }) ??
        [];
      for (const a of anims) a.pause();
      return anims.length;
    });
    expect(paused, "the closing copy was animating").toBeGreaterThan(0);
    await expect(page.getByTestId("wipe-stage")).toBeHidden({ timeout: 2_000 });
    expect(new URL(page.url()).pathname, "before the Wallet commits").toBe(`/shops/${shopId}`);
    await expect(page).toHaveURL("/wallet", { timeout: 15_000 });
    await settled(page);
    expect(
      await page.evaluate(() => document.querySelector<HTMLElement>("[data-route-content]")?.inert),
      "the Wallet is live again",
    ).toBe(false);
  });

  test("[P5-14] a tap before the wipe's code has arrived: the shop opens with the normal slide", async ({
    page,
    signInAs,
  }) => {
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    // Which script is the wipe's, then the same page with that one still on its way.
    const own = new Set<string>();
    page.on("response", (r) => {
      if (r.url().endsWith(".js")) own.add(r.url());
    });
    await openPage(page, "/wallet");
    const code: string[] = [];
    for (const url of own) {
      const body = await (await page.request.get(url)).text();
      if (body.includes("wipeClone") || body.includes("data-wipe-clone")) code.push(url);
    }
    expect(code, "the wipe's own script").toHaveLength(1);
    let arrive = (): void => {};
    const held = new Promise<void>((r) => {
      arrive = r;
    });
    await page.route(code[0] ?? "", async (route) => {
      await held;
      await route.continue().catch(() => undefined);
    });
    // KI-52: a reload cancels what the page still fetches, and the `after-hydration` chunk is asked for as it hydrates.
    await hydrated(page);
    await page.waitForLoadState("networkidle");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("wipe-stage")).not.toHaveAttribute("data-ready");
    await clearAnimations(page);
    await card(page).click();
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await expect(page.getByTestId("member-shop-name")).toBeVisible();
    await expect(page.getByTestId("wipe-stage")).toBeHidden();
    await settled(page);
    await page.getByTestId("shop-back").click();
    await expect(page).toHaveURL("/wallet");
    await settled(page);
    arrive();
  });

  test("[PD-08] reduced motion: no metal, no circle, no sinking; the page simply arrives", async ({
    page,
    signInAs,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    await recordAnimations(page);
    await openPage(page, "/wallet");
    await record(page);
    await clearAnimations(page);
    await card(page).click({ position: { x: 60, y: 24 } });
    await expect(page).toHaveURL(`/shops/${shopId}`);
    await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café");
    await settled(page);
    // None of the wipe's parts was started, not even for 0 ms (the recorder sees every `animate()` call); no frame
    // showed them either (an upper bound, every engine).
    const into = await wipeParts(page);
    expect(
      [into.metal, into.open, into.sink].flat().length,
      `wipe parts started:\n${into.log}`,
    ).toBe(0);
    const s = await seen(page);
    expect(s.stage).toBe(0);
    expect(s.clip).toBe(0);
    expect(s.sunk).toBe(0);
    await clearAnimations(page);
    await page.getByTestId("shop-back").click();
    await expect(page).toHaveURL("/wallet");
    await settled(page);
    const back = await wipeParts(page);
    expect(
      [back.close, back.rise].flat().length,
      `wipe parts started on the way back:\n${back.log}`,
    ).toBe(0);
    expect((await seen(page)).clone).toBe(0);
  });

  test("[PD-08] screens: the wipe frozen at 300, 500 and 800 ms after the tap, at 390 and 1440, for inspection", async ({
    page,
    browserName,
    signInAs,
  }) => {
    test.skip(
      browserName !== "chromium",
      "slows animations through the Chromium DevTools protocol",
    );
    // Four loads and six shots at the phone's density (2.6, also at 1440): 17–20 s alone on pixel7, past 30 s beside
    // other workers (KI-10, P5-03). Every wait inside keeps its own limit.
    test.setTimeout(60_000);
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      // Warm the shop route, so it commits right after the tap and the frames show the reference's +110 ms.
      await openPage(page, `/shops/${shopId}`);
      await openPage(page, "/wallet");
      await expect(card(page)).toBeVisible();
      // Every animation at a tenth of its speed, so the page commits while the wipe is still early.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
      await card(page).click({ position: { x: 60, y: 24 } });
      // The shop content's circle exists once the page committed (not the Wallet's sink, which starts at the
      // tap); then every animation is put on the tap's clock (the metal started at the tap) and frozen.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              [...document.querySelectorAll<HTMLElement>("[data-route-content]")]
                .pop()
                ?.getAnimations()
                .some((a) => (a.effect as KeyframeEffect | null)?.getKeyframes()[0]?.clipPath) ??
              false,
          ),
        )
        .toBe(true);
      for (const ms of [300, 500, 800]) {
        await page.evaluate((t) => {
          const metal = document.querySelector(".m-wipe-stage > .m-wipe")?.getAnimations()[0];
          const now = Number(metal?.currentTime ?? t);
          for (const a of document.getAnimations()) {
            // The view transition's own morph runs on: frozen, its DOM update times out (a page error).
            const pseudo = (a.effect as KeyframeEffect | null)?.pseudoElement ?? "";
            if (pseudo.startsWith("::view-transition")) continue;
            a.pause();
            a.currentTime = Math.max(0, Number(a.currentTime ?? 0) + (t - now));
          }
        }, ms);
        // Not `shoot`: it disables animations, which finishes them (the wipe would show its end state).
        await page.screenshot({
          path: `.artifacts/screens/PD-08/wipe-${String(width)}-${String(ms)}ms--${test.info().project.name}.png`,
          animations: "allow",
        });
      }
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
      // Land them: play() on a paused animation already past its end would restart it.
      await page.evaluate(() => {
        for (const a of document.getAnimations()) {
          // The view transition's morph too: a resize while it runs aborts it (a page error).
          const end = a.effect?.getComputedTiming().endTime;
          if (typeof end === "number" && Number.isFinite(end)) a.finish();
          else a.play();
        }
      });
      await expect(page).toHaveURL(`/shops/${shopId}`);
      await settled(page);
    }
  });

  test("[PD-08] the wipe in and back under 4× CPU throttling: no long task over 65 ms while it plays @perf", async ({
    page,
    signInAs,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
    const me = await signInAs("customer");
    const shopId = await seedShop(page, me.userId);
    // One whole run of the wipe and its way back; a run in which the runner starved the page is taken again (KI-378).
    const once = async (): Promise<Judged[]> => {
      await openPage(page, "/wallet");
      await expect(card(page)).toBeVisible();
      // Warm the shop route first (its code and data), so the trace measures the wipe, not a first compile.
      await openPage(page, `/shops/${shopId}`);
      await openPage(page, "/wallet");
      await expect(card(page)).toBeVisible();
      const { cdp } = await throttleCpu(page, test.info());
      const stopTrace = await traceMainThread(page);
      // Each long task keeps its start time: the observer delivers entries later, in a task of its own, so the
      // navigation commit's entry can arrive after the shop content has already taken the wipe (KI-230). Which side
      // of that moment a task belongs to is decided by when it started, not by when it was reported.
      await page.evaluate(() => {
        const w = window as unknown as {
          __long: { start: number; ms: number }[];
          __longObs: PerformanceObserver;
        };
        w.__long = [];
        w.__longObs = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) w.__long.push({ start: e.startTime, ms: e.duration });
        });
        w.__longObs.observe({ type: "longtask", buffered: false });
        // The wipe usually opens on the loading cover and the shop page streams in under it (KI-234): the task that
        // inserts the shop's content is that commit too, though it starts after the mark. A MutationObserver callback
        // runs at the end of the task that made the change, so this time falls inside the commit's long task.
        const m = new MutationObserver(() => {
          if (!document.querySelector('[data-testid="member-shop-name"]')) return;
          (window as unknown as { __shopIn: number }).__shopIn = performance.now();
          m.disconnect();
        });
        m.observe(document.body, { childList: true, subtree: true });
      });
      await card(page).click({ position: { x: 60, y: 24 } });
      // The navigation's own commit (React rendering the shop page: 178 ms at 4× without any wipe, 22 Nov
      // baseline; FOLLOWUPS) is one long task the wipe can't avoid; it is recorded, and the trace judges the wipe
      // from the moment the shop content took it until the way back has landed.
      // The moment the shop content took the wipe: everything that started before it is the navigation's commit.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const w = window as unknown as { __took?: number };
            const wiping =
              [...document.querySelectorAll<HTMLElement>("[data-route-content]")]
                .pop()
                ?.getAnimations()
                .some((a) => (a.effect as KeyframeEffect | null)?.getKeyframes()[0]?.clipPath) ??
              false;
            if (wiping) w.__took ??= performance.now();
            return wiping;
          }),
        )
        .toBe(true);
      const took = await page.evaluate(() => (window as unknown as { __took: number }).__took);
      await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café", {
        timeout: 15_000,
      });
      await settled(page);
      // The way back has its own navigation commit (React rendering the Wallet again), stamped the same way (#264).
      await page.evaluate(() => {
        // Added, not merely present: the Wallet can stay in the document, hidden, while the shop is shown.
        const card = '[data-testid="wallet-card"]';
        const m = new MutationObserver((records) => {
          const added = records.some((r) =>
            [...r.addedNodes].some(
              (n) => n instanceof Element && (n.matches(card) || n.querySelector(card) !== null),
            ),
          );
          if (!added) return;
          (window as unknown as { __walletIn: number }).__walletIn = performance.now();
          m.disconnect();
        });
        m.observe(document.body, { childList: true, subtree: true });
        // When the way back has stopped playing: the first frame with no wipe stage, clone or animation on the route
        // content after one was seen. A task that holds up the last frames starts before that frame, so it still counts.
        const w = window as unknown as { __backEnd?: number };
        let seen = false;
        const frame = (now: number): void => {
          const c = [...document.querySelectorAll<HTMLElement>("[data-route-content]")].pop();
          const playing =
            document.querySelector('[data-testid="wipe-stage"]:not([hidden])') !== null ||
            document.querySelector("[data-wipe-clone]") !== null ||
            (c?.getAnimations().length ?? 0) > 0;
          if (playing) seen = true;
          else if (seen) {
            w.__backEnd = now;
            return;
          }
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      await page.getByTestId("shop-back").click();
      await expect(card(page)).toBeVisible({ timeout: 15_000 });
      await settled(page);
      const thread = await stopTrace();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      const all = await page.evaluate(() => {
        const w = window as unknown as {
          __long: { start: number; ms: number }[];
          __longObs: PerformanceObserver;
        };
        for (const e of w.__longObs.takeRecords())
          w.__long.push({ start: e.startTime, ms: e.duration });
        w.__longObs.disconnect();
        return w.__long;
      });
      const [shopIn, walletIn, backEnd] = await page.evaluate(() => {
        const w = window as unknown as {
          __shopIn?: number;
          __walletIn?: number;
          __backEnd?: number;
        };
        return [w.__shopIn ?? Number.NaN, w.__walletIn ?? Number.NaN, w.__backEnd ?? Number.NaN];
      });
      // The commits: what started before the mark, the task that inserted the shop's content, and the way back's
      // task that inserted the Wallet again (#264; a 1 ms margin for the entries' rounded times). Judged: the rest that
      // started before the way back stopped playing (work after it isn't the wipe's, #264).
      type Task = { start: number; ms: number };
      const holds = (t: Task, at: number): boolean => t.start <= at + 1 && at <= t.start + t.ms + 1;
      const isCommit = (t: Task): boolean =>
        t.start < took || holds(t, shopIn) || holds(t, walletIn);
      expect(backEnd, "the way back played and stopped").toBeGreaterThan(took);
      const commit = all.filter(isCommit).map((t) => t.ms);
      const later = all.filter((t) => !isCommit(t) && !(t.start < backEnd));
      const judged = all.filter((t) => !isCommit(t) && t.start < backEnd);
      const long = judged.map((t) => t.ms);
      const trace = `navigation commit ${JSON.stringify(commit.map(Math.round))} ms (shop content in ${String(Math.round(shopIn - took))} ms, Wallet back in ${String(Math.round(walletIn - took))} ms, way back stopped at ${String(Math.round(backEnd - took))} ms after the content took the wipe); during the wipe: long tasks ${String(long.length)} (max ${String(Math.round(Math.max(0, ...long)))} ms; started ${JSON.stringify(judged.map((t) => `${String(Math.round(t.start - took))}+${String(Math.round(t.ms))}`))} ms after the content took the wipe); after it: ${JSON.stringify(later.map((t) => `${String(Math.round(t.start - took))}+${String(Math.round(t.ms))}`))}`;
      test.info().annotations.push({ type: "wipe trace", description: trace });
      // In the run log too, so CI's perf job shows the commit's size on every push (FOLLOWUPS: Wallet → shop commit).
      console.warn(`[wipe-trace] ${test.info().project.name} ${trace}`);
      return judged.map((t) => {
        const { cpu, parts } = thread.during(t.start, t.ms);
        return {
          what: `${String(Math.round(t.start - took))} ms after the content took the wipe, ${parts}`,
          ms: t.ms,
          cpu,
          limit: LONG_TASK_MS,
        };
      });
    };
    await judgeMainThread(test.info(), once);
  });
});
