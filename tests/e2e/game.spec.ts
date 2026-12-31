import { gzipSync } from "node:zlib";
import { type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { LONG_TASK_MS, medianFrameRate, throttleCpu } from "./support/cpu-throttle";
import { expectNothingCovers } from "./support/occlusion";
import { expect, test, testApiHeaders } from "./support/test";
import { STACK } from "../../src/lib/game/stack";

// P4-06 Stack the Gold on the production build: the start screen and shop picker, a game played with real taps
// and keys to game over, the Wallet's game card (C-63), reduced motion, crisp canvas at DPR 1/2/3 and a state that
// survives a resize, the engine chunk's size, and under 4× CPU: long tasks and tap latency (@perf), frame rate
// (@fps), no heap growth across 10 games. Screens at 320, 390 and 1440 (.artifacts/screens/P4-06).

type Hook = {
  state: () => {
    phase: "playing" | "over";
    score: number;
    drops: number;
    t: number;
    bars: { x: number; w: number }[];
    moving: { x: number; w: number };
    slices: { y: number; age: number }[];
  };
  running: () => boolean;
  frames: () => number;
  aim: (to: "perfect" | "miss") => void;
};
type GameWindow = { __mozGame?: Hook };

async function seedShop(
  request: APIRequestContext,
  userId: string,
  name: string,
  status: "active" | "suspended" | "closed" = "active",
): Promise<string> {
  const res = await request.post("/api/test/shop", {
    data: { status, name, memberUserId: userId },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { shopId: string }).shopId;
}

const hookState = (page: Page) =>
  page.evaluate(() => (window as unknown as GameWindow).__mozGame?.state() ?? null);

async function openGame(page: Page): Promise<void> {
  await page.goto("/game");
  await expect(page.getByRole("heading", { level: 1, name: "Stack the Gold" })).toBeVisible();
  await expect(page.getByTestId("game-play")).toBeEnabled();
}

async function play(page: Page): Promise<void> {
  await page.getByTestId("game-play").click();
  await expect(page.getByTestId("game-surface")).toBeVisible();
  await page.waitForFunction(() => (window as unknown as GameWindow).__mozGame?.running() === true);
}

/** One real tap on the game area after the bar is held where `to` says. */
async function tap(page: Page, to: "perfect" | "miss"): Promise<void> {
  const before = (await hookState(page))?.drops ?? 0;
  await page.evaluate((aim) => (window as unknown as GameWindow).__mozGame?.aim(aim), to);
  await page.getByTestId("game-surface").click({ position: { x: 40, y: 200 } });
  await page.waitForFunction(
    (n) => ((window as unknown as GameWindow).__mozGame?.state().drops ?? 0) > n,
    before,
  );
}

/**
 * Game over shows once the missed bar has fallen: 900 ms of game time, and a frame moves game time by at most
 * 50 ms, so a frame-starved browser (Linux WebKit after a load, KI-10: ~1 frame a second) needs up to ~18 s.
 */
async function toGameOver(page: Page): Promise<void> {
  await tap(page, "miss");
  await expect(page.getByTestId("game-over")).toBeVisible({ timeout: 30_000 });
}

/**
 * From md up the start and game-over screens show the game's card with a still stack (P4-B close D2): it comes from
 * the engine's lazy chunk, so it is waited for (a shot taken earlier shows an empty card) and checked to be drawn
 * (some painted pixels on its canvas).
 */
async function stillDrawn(page: Page, panel: string): Promise<void> {
  const still = page.getByTestId(panel).getByTestId("game-still");
  await expect(still).toBeVisible();
  await expect
    .poll(() =>
      still.evaluate((c: HTMLCanvasElement) => {
        const copy = document.createElement("canvas");
        copy.width = c.width;
        copy.height = c.height;
        const ctx = copy.getContext("2d");
        if (!ctx || c.width < 1 || c.height < 1) return 0;
        ctx.drawImage(c, 0, 0);
        const px = ctx.getImageData(0, 0, c.width, c.height).data;
        let painted = 0;
        for (let i = 3; i < px.length; i += 4) if ((px[i] ?? 0) > 0) painted++;
        return painted;
      }),
    )
    .toBeGreaterThan(0);
}

/**
 * Call before the game ends: waits out the last perfect drop's sparks (same engine, same canvas), then notes every
 * later start of the engine, so `sparksGone` can tell "they have ended" from "they haven't begun".
 */
async function watchSparks(page: Page): Promise<void> {
  await expect(page.locator("html")).not.toHaveAttribute("data-fx-live", { timeout: 15_000 });
  await page.evaluate(() => {
    const root = document.documentElement;
    new MutationObserver(() => {
      if (root.hasAttribute("data-fx-live")) root.dataset.testSparks = "ran";
    }).observe(root, { attributeFilter: ["data-fx-live"] });
  });
}

/** [P5-14] The "A new best!" sparks ran and ended by themselves: the engine has stopped, its canvas holds no pixel. */
async function sparksGone(page: Page): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute("data-test-sparks", "ran", {
    timeout: 15_000,
  });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const c = document.querySelector<HTMLCanvasElement>("canvas[data-fx]");
          const ctx = c?.getContext("2d");
          if (!c || !ctx || c.width < 1 || c.height < 1) return "never drew";
          if (document.documentElement.hasAttribute("data-fx-live")) return "drawing";
          const px = ctx.getImageData(0, 0, c.width, c.height).data;
          for (let i = 3; i < px.length; i += 4) if ((px[i] ?? 0) > 0) return "left behind";
          return "gone";
        }),
      { timeout: 15_000 },
    )
    .toBe("gone");
}

/**
 * Scores past 999 fit (edge case): written as a five-digit score, the number stays on one line inside its box and
 * a label beside it stays whole (on a narrow phone it may move under the number, never break). Reaching 99,999 by
 * play would take hours, so the check writes the formatted text the screen shows (`toLocaleString("en-GB")`) and
 * measures the layout.
 */
async function bigScoreFits(page: Page, testId: string, inside: string): Promise<void> {
  const fit = await page.getByTestId(testId).evaluate((el, boxId) => {
    const spans: Element[] = el.matches("span") ? [el] : Array.from(el.querySelectorAll("span"));
    const num = spans.at(0);
    const label = spans.at(1);
    if (!num) return { ok: false, why: "no number" };
    num.textContent = (99_999).toLocaleString("en-GB");
    const oneLine = (e: Element): boolean => {
      const cs = getComputedStyle(e);
      const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
      return e.getBoundingClientRect().height <= line * 1.5;
    };
    const box = document.querySelector(`[data-testid="${boxId}"]`)?.getBoundingClientRect();
    if (!box) return { ok: false, why: "no box" };
    const parts = label ? [num, label] : [num];
    const inBox = parts.every((e) => {
      const r = e.getBoundingClientRect();
      return r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
    });
    const n = num.getBoundingClientRect();
    return {
      ok: parts.every(oneLine) && inBox && el.scrollWidth <= el.clientWidth + 1,
      why: `number ${String(n.left)}–${String(n.right)} × ${String(n.height)}, label ${label ? String(label.getBoundingClientRect().height) : "none"}, box ${String(box.left)}–${String(box.right)}`,
    };
  }, inside);
  expect(fit.ok, `${testId}: ${fit.why}`).toBe(true);
}

/** Game over at rest: the score's count-up has reached the score the screen reader copy holds (P4-B close D5). */
const countedUp = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByTestId("game-final")
        .evaluate(
          (el) =>
            el.querySelector("span")?.textContent ===
            el.querySelector(".sr-only")?.textContent.split(" ")[0],
        ),
    )
    .toBe(true);

// The same frame-starved WebKit plays every game in this file slowly (KI-10): its tests get the slow allowance.
test.beforeEach(({ browserName }) => {
  if (browserName === "webkit") test.slow();
});

test("[P4-06] start screen, shop picker, real taps and keys to game over, play again", async ({
  page,
  signInAs,
  request,
}) => {
  const me = await signInAs("customer");
  await seedShop(request, me.userId, "Picker Café");
  await seedShop(request, me.userId, "Gone Bakery", "closed");
  await openGame(page);
  const picker = page.getByRole("group", { name: "Play for" });
  await expect(picker.getByRole("button", { name: "Picker Café" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Gone Bakery" })).toHaveCount(0);
  await expect(page.getByTestId("game-skip")).toHaveAttribute("href", "/wallet");
  await picker.getByRole("button", { name: "Picker Café" }).click();
  await expect(page.getByTestId("game-play")).toHaveText("Play for Picker Café");

  await play(page);
  await tap(page, "perfect");
  await tap(page, "perfect");
  // The keyboard drops too.
  await page.evaluate(() => (window as unknown as GameWindow).__mozGame?.aim("perfect"));
  await page.keyboard.press("Space");
  await page.waitForFunction(
    () => (window as unknown as GameWindow).__mozGame?.state().score === 3,
  );
  await expect(page.getByTestId("game-score")).toHaveText("3");
  await watchSparks(page);
  await toGameOver(page);
  await expect(page.getByTestId("game-final")).toContainText("3");
  await expect(page.getByTestId("game-over")).toContainText("You played for Picker Café.");
  await expect(page.getByTestId("game-best")).toHaveText("A new best!");
  await expect(page.getByTestId("game-live")).toHaveText(
    "Game over. You stacked 3 bars. A new best.",
  );
  // [P5-14] From md up the picture is the stack that was built: the first bar and the three placed on it.
  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await stillDrawn(page, "game-over");
    await expect(page.getByTestId("game-over").getByTestId("game-still")).toHaveAttribute(
      "data-bars",
      "4",
    );
  }
  await sparksGone(page);
  // The loop has stopped.
  expect(await page.evaluate(() => (window as unknown as GameWindow).__mozGame)).toBeUndefined();

  await page.getByTestId("game-again").click();
  await page.waitForFunction(() => (window as unknown as GameWindow).__mozGame?.running() === true);
  await toGameOver(page);
  await expect(page.getByTestId("game-best")).toContainText("Your best: 3");
});

test("[P4-06] share on game over: Web Share with no personal data, else the link copied", async ({
  page,
  signInAs,
}) => {
  await signInAs("customer");
  await page.addInitScript(() => {
    const w = window as unknown as { __shared: unknown[] };
    w.__shared = [];
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: (data: unknown) => {
        w.__shared.push(data);
        return Promise.resolve();
      },
    });
  });
  await openGame(page);
  await play(page);
  await tap(page, "perfect");
  await toGameOver(page);
  await page.getByTestId("game-share").click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared))
    .toEqual([
      {
        title: "Stack the Gold",
        text: "I stacked 1 gold bar in Stack the Gold on Moz Rewards.",
        url: new URL("/game", page.url()).toString(),
      },
    ]);
});

for (const size of [
  { width: 320, height: 720, slot: 0 },
  { width: 390, height: 844, slot: 0 },
  { width: 1440, height: 900, slot: 1 },
]) {
  test(`[P4-06] Wallet game card at ${String(size.width)} opens the game (C-63)`, async ({
    page,
    signInAs,
    request,
    shoot,
  }) => {
    const me = await signInAs("customer");
    await seedShop(request, me.userId, "Card Café");
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto("/wallet");
    const cards = page.getByTestId("wallet-game-card");
    await expect(cards.nth(size.slot)).toBeVisible();
    await expect(cards.nth(1 - size.slot)).toBeHidden();
    if (size.width < 768) {
      // Below the summary strip, above the shop cards.
      const card = await cards.nth(0).boundingBox();
      const shops = await page.getByRole("heading", { name: /Your shops/ }).boundingBox();
      const summary = await page.getByTestId("summary-rewards").boundingBox();
      expect(card && summary && card.y > summary.y).toBe(true);
      expect(card && shops && card.y < shops.y).toBe(true);
    } else {
      const aside = await page
        .getByRole("complementary", { name: "Rewards, game and activity" })
        .boundingBox();
      const card = await cards.nth(1).boundingBox();
      expect(card && aside && card.x >= aside.x).toBe(true);
    }
    // Shot at rest: the pointer off the nav rail (it opens on hover) and off the cards (P4-B close D6).
    await page.mouse.move(size.width - 4, size.height - 4);
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every(
          (a) =>
            a.playState !== "running" ||
            a.effect?.getTiming().iterations === Infinity ||
            a.timeline !== document.timeline,
        ),
    );
    await shoot(`wallet-game-card-${String(size.width)}`, { fullPage: false });
    await cards.nth(size.slot).getByTestId("wallet-game-play").click();
    await expect(page).toHaveURL(/\/game$/);
    await expect(page.getByRole("heading", { level: 1, name: "Stack the Gold" })).toBeVisible();
  });
}

test("[P4-06] reduced motion: the falling bar fades where it was (no fall) within the short fade", async ({
  page,
  signInAs,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInAs("customer");
  await openGame(page);
  await expect(page.locator("html")).toHaveClass(/(^|\s)rm(\s|$)/);
  await play(page);
  await page.evaluate(() => (window as unknown as GameWindow).__mozGame?.aim("miss"));
  // Every frame's falling piece, recorded in the page from before the drop until it is gone.
  const recorded = page.evaluate(async () => {
    const out: { y: number; age: number }[] = [];
    const start = performance.now();
    while (performance.now() - start < 3_000) {
      await new Promise<number>(requestAnimationFrame);
      const s = (window as unknown as GameWindow).__mozGame?.state();
      if (!s) break; // the game ended and its hook went
      const c = s.slices[0];
      if (c) out.push({ y: c.y, age: c.age });
      else if (s.phase === "over") break;
    }
    return out;
  });
  await page.keyboard.press("Space");
  const frames = await recorded;
  expect(frames.length).toBeGreaterThan(0);
  for (const f of frames) expect(f.y).toBe(0);
  expect(Math.max(...frames.map((f) => f.age))).toBeLessThan(STACK.slice.fadeMs);
  await expect(page.getByTestId("game-over")).toBeVisible();
});

test("[P4-06] crisp at DPR 1, 2 and 3; a resize or rotation keeps the game", async ({
  browser,
  page,
  signInAs,
}) => {
  await signInAs("customer");
  const cookies = await page.context().cookies();
  for (const dpr of [1, 2, 3]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: dpr,
    });
    await ctx.addCookies(cookies);
    const p = await ctx.newPage();
    await openGame(p);
    await play(p);
    const backing = await p.getByTestId("game-canvas").evaluate((c: HTMLCanvasElement) => {
      const box = c.getBoundingClientRect();
      return { w: c.width, h: c.height, cssW: box.width, cssH: box.height, dpr: devicePixelRatio };
    });
    expect(backing.dpr).toBe(dpr);
    expect(backing.w).toBe(Math.round(backing.cssW * dpr));
    expect(backing.h).toBe(Math.round(backing.cssH * dpr));
    if (dpr === 2) {
      await tap(p, "perfect");
      const before = await hookState(p);
      await p.setViewportSize({ width: 844, height: 390 }); // rotation
      await expect
        .poll(() =>
          p
            .getByTestId("game-canvas")
            .evaluate(
              (c: HTMLCanvasElement) => c.width - Math.round(c.getBoundingClientRect().width * 2),
            ),
        )
        .toBe(0);
      expect(
        await p.getByTestId("game-canvas").evaluate((c: HTMLCanvasElement) => c.width),
      ).toBeGreaterThan(390 * 2);
      const after = await hookState(p);
      expect(after?.score).toBe(before?.score);
      expect(after?.bars).toEqual(before?.bars);
      expect(after?.phase).toBe("playing");
    }
    await ctx.close();
  }
});

test("[P4-06] the game engine is its own chunk, ≤ 40 KB gzip, fetched before Play", async ({
  page,
  signInAs,
}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "bytes are the same in every engine");
  await signInAs("customer");
  const scripts: Promise<{ url: string; engine: boolean; gzip: number }>[] = [];
  page.on("response", (res) => {
    if (res.request().resourceType() !== "script") return;
    scripts.push(
      res
        .body()
        .then((b) => ({
          url: res.url(),
          engine: b.includes("__mozGame"),
          gzip: gzipSync(b).length,
        }))
        .catch(() => ({ url: res.url(), engine: false, gzip: 0 })),
    );
  });
  await openGame(page);
  await expect
    .poll(async () => (await Promise.all(scripts)).filter((s) => s.engine).length, {
      message: "the engine chunk was fetched at idle",
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  const engine = (await Promise.all(scripts)).filter((s) => s.engine);
  testInfo.annotations.push({
    type: "game engine chunk (gzip bytes)",
    description: engine.map((s) => `${s.url.split("/").pop() ?? ""} ${String(s.gzip)}`).join(", "),
  });
  for (const s of engine) expect(s.gzip).toBeLessThanOrEqual(40 * 1024);
  // The route's initial JS (everything but the engine, fetched before it): DESIGN §12's customer-route budget is
  // Lighthouse's to enforce (tests/perf, route `game`); logged here so a task run already shows it.
  const initial = (await Promise.all(scripts)).filter((s) => !s.engine);
  testInfo.annotations.push({
    type: "game route initial JS (gzip bytes)",
    description: String(initial.reduce((n, s) => n + s.gzip, 0)),
  });
  console.warn(
    `[game-js] initial ${String(initial.reduce((n, s) => n + s.gzip, 0))} engine ${engine.map((s) => s.gzip).join("+")}`,
  );
});

for (const size of [
  { width: 320, height: 640 },
  { width: 320, height: 720 },
  // An iPhone 14's page area under Safari's bars.
  { width: 390, height: 664 },
  { width: 1440, height: 900 },
]) {
  const at = `${String(size.width)}x${String(size.height)}`;
  test(`[P4-06] at ${at}: no sideways scroll; on phones every button ≥ 44 px in the lower half, none under the dock (screens)`, async ({
    page,
    signInAs,
    request,
    shoot,
  }) => {
    // Inspection screens and layout checks: one browser is enough (a canvas redrawn every frame at a phone's DPR
    // 2.6 made pixel7's screenshot time out in the container).
    test.skip(test.info().project.name !== "chromium", "inspection screens: one browser is enough");
    const me = await signInAs("customer");
    await seedShop(request, me.userId, "Thumb Café");
    await page.setViewportSize(size);
    await openGame(page);
    const check = async (panel: string): Promise<void> => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${panel} at ${String(size.width)}`).toBeLessThanOrEqual(0);
      if (size.width > 390) return;
      const buttons = page.getByTestId(panel).locator("button:visible, a:visible");
      for (const b of await buttons.all()) {
        const box = await b.boundingBox();
        expect(box, `${panel} control`).not.toBeNull();
        if (!box) continue;
        // A chip is 40 px with a 44 px hit area (`hit-44`); everything else is 44 px itself.
        const hit44 = await b.evaluate((el) => el.classList.contains("hit-44"));
        expect(box.height).toBeGreaterThanOrEqual(hit44 ? 40 : 44);
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.y + box.height / 2).toBeGreaterThan(size.height / 2);
      }
      // Nothing under the dock or its Scan coin before scrolling (P4-B close Q3).
      await expectNothingCovers(page.getByTestId(panel));
    };
    await check("game-start");
    if (size.width >= 768) {
      await stillDrawn(page, "game-start");
      // Shot at rest: the pointer off the nav rail, which opens on hover (P4-B close D6).
      await page.mouse.move(size.width - 4, size.height - 4);
      await page.waitForFunction(() =>
        document
          .getAnimations()
          .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      );
    }
    await shoot(`start-${at}`, { fullPage: false });
    await play(page);
    await tap(page, "perfect");
    await tap(page, "perfect");
    // The whole game area takes the tap: its box spans the content width.
    const area = await page.getByTestId("game-surface").boundingBox();
    expect(area && area.width).toBeGreaterThanOrEqual(Math.min(size.width, 560) - 32);
    await shoot(`play-${at}`, { fullPage: false });
    await toGameOver(page);
    await check("game-over");
    await countedUp(page);
    if (size.width >= 768) await stillDrawn(page, "game-over");
    await shoot(`over-${at}`, { fullPage: false });
    // Last, as it rewrites the shown numbers: a score past 999 fits, in play and on game over.
    await bigScoreFits(page, "game-final", "game-over");
    await page.getByTestId("game-again").click();
    await expect(page.getByTestId("game-surface")).toBeVisible();
    await bigScoreFits(page, "game-score", "game-surface");
  });
}

test("[P4-06] game over arrives: lines rise 8 px and fade in 60 ms apart, the score counts up, focus on the result heading", async ({
  page,
  signInAs,
}) => {
  test.skip(test.info().project.name !== "chromium", "motion values: one engine is enough");
  await signInAs("customer");
  await page.setViewportSize({ width: 390, height: 844 });
  await openGame(page);
  await play(page);
  for (let i = 0; i < 3; i += 1) await tap(page, "perfect");
  await toGameOver(page);
  // Focus lands on the result heading, never on the page body or a button (P4-B close Q5).
  await expect(page.getByTestId("game-over-heading")).toBeFocused();
  await expect(page.getByTestId("game-over-heading")).toHaveText("Game over. Practice game.");
  const rises = await page.getByTestId("game-over").evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>(".m-game-in")].map((el) => {
      const a = el.getAnimations().find((x) => (x as CSSAnimation).animationName === "m-game-rise");
      const k = a?.effect instanceof KeyframeEffect ? a.effect.getKeyframes() : [];
      const t = a?.effect?.getTiming();
      return {
        place: el.style.getPropertyValue("--i"),
        duration: t?.duration,
        delay: t?.delay,
        from: { opacity: k[0]?.opacity, transform: k[0]?.transform },
        to: { opacity: k.at(-1)?.opacity, transform: k.at(-1)?.transform },
      };
    }),
  );
  expect(rises.length).toBeGreaterThanOrEqual(6);
  for (const r of rises) {
    expect(r.duration).toBe(380);
    expect(r.delay).toBe(Number(r.place) * 60);
    expect(r.from).toEqual({ opacity: "0", transform: "translateY(8px)" });
    expect(r.to).toEqual({ opacity: "1", transform: "none" });
  }
  // Ease out (DESIGN §7.1), read from the rule (the keyframes carry it per frame).
  const easing = await page
    .getByTestId("game-final")
    .evaluate((el) => getComputedStyle(el).animationTimingFunction);
  expect(easing).toBe("cubic-bezier(0.22, 1, 0.36, 1)");
  // End state: every line at rest, the score at its final value.
  await expectNothingCovers(page.getByTestId("game-over"));
  for (const el of await page.getByTestId("game-over").locator(".m-game-in").all()) {
    expect(await el.evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    // At rest: no offset left (the fill holds the end frame's identity matrix).
    expect(
      await el.evaluate((e) => {
        const t = getComputedStyle(e).transform;
        return t === "none" || new DOMMatrixReadOnly(t).isIdentity;
      }),
    ).toBe(true);
  }
  await expect(page.getByTestId("game-final").locator("span").first()).toHaveText("3");
});

test("[P4-06] game over: a tap ends the entrance at once and Play again works mid-entrance; reduced motion starts visible", async ({
  page,
  signInAs,
}) => {
  test.skip(test.info().project.name !== "chromium", "motion values: one engine is enough");
  await signInAs("customer");
  await page.setViewportSize({ width: 390, height: 844 });
  await openGame(page);
  await play(page);
  await tap(page, "perfect");
  await toGameOver(page);
  // Mid-entrance: Play again starts the next game straight away (the entrance never blocks it). A real click
  // where the button is now (`force`: Playwright would otherwise wait for the rise to end).
  await page.getByTestId("game-again").click({ force: true });
  await expect(page.getByTestId("game-surface")).toBeVisible();
  await page.waitForFunction(() => (window as unknown as GameWindow).__mozGame?.running() === true);
  await tap(page, "perfect");
  await tap(page, "perfect");
  await toGameOver(page);
  const panel = page.getByTestId("game-over");
  await panel.dispatchEvent("pointerdown");
  await expect(panel).toHaveAttribute("data-entered", "");
  expect(
    await panel.evaluate(
      (root) => [...root.querySelectorAll(".m-game-in")].flatMap((el) => el.getAnimations()).length,
    ),
  ).toBe(0);
  await expect(page.getByTestId("game-final").locator("span").first()).toHaveText("2");

  // Reduced motion: no rise at all, every line visible from the first frame.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openGame(page);
  await play(page);
  await toGameOver(page);
  const still = await page.getByTestId("game-over").evaluate((root) =>
    [...root.querySelectorAll(".m-game-in")].map((el) => ({
      animations: el.getAnimations().length,
      opacity: getComputedStyle(el).opacity,
    })),
  );
  for (const s of still) expect(s).toEqual({ animations: 0, opacity: "1" });
});

test("[P4-06] a long shop name: 'Play for <name>' stays one line inside the button at 320, the whole name its accessible name", async ({
  page,
  signInAs,
  request,
}) => {
  test.skip(test.info().project.name !== "chromium", "layout check: one browser is enough");
  const me = await signInAs("customer");
  const name = "The Extremely Long Named Golden Owl Coffee House and Bakery of Upper Street N1 X";
  expect(name).toHaveLength(80);
  await seedShop(request, me.userId, name);
  await page.setViewportSize({ width: 320, height: 640 });
  await openGame(page);
  await page.getByRole("button", { name, exact: true }).click();
  const playButton = page.getByTestId("game-play");
  await expect(playButton).toHaveAccessibleName(`Play for ${name}`);
  const fit = await playButton.evaluate((b) => {
    const label = b.querySelector(".m-game-play-name");
    const box = b.getBoundingClientRect();
    const l = label?.getBoundingClientRect();
    return {
      height: box.height,
      truncated: label ? label.scrollWidth > label.clientWidth : false,
      inside: l ? l.left >= box.left && l.right <= box.right : false,
      lineHeight: label ? parseFloat(getComputedStyle(label).lineHeight) || 20 : 0,
      labelHeight: l?.height ?? 0,
    };
  });
  expect(fit.height).toBe(54);
  expect(fit.truncated).toBe(true);
  expect(fit.inside).toBe(true);
  expect(fit.labelHeight).toBeLessThanOrEqual(fit.lineHeight * 1.5);
  await expect(page.getByTestId("game-play").locator(".m-game-play-name")).toHaveCSS(
    "text-overflow",
    "ellipsis",
  );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

/** A 30 s game under the calibrated 4× CPU with a real tap every ~600 ms (each a perfect drop, so it lasts). */
async function throttledGame(page: Page, info: TestInfo) {
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[]; __events: number[] };
    w.__long = [];
    w.__events = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
    // Tap-to-next-paint (INP's measure) for every pointer press on the game.
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceEventTiming[])
        if (e.name === "pointerdown" || e.name === "pointerup" || e.name === "click")
          w.__events.push(e.duration);
    }).observe({
      type: "event",
      buffered: false,
      durationThreshold: 16,
    } as PerformanceObserverInit);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openGame(page);
  await play(page);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[]; __events: number[] };
    w.__long = [];
    w.__events = [];
  });
  const { cdp } = await throttleCpu(page, info);
  const surface = page.getByTestId("game-surface");
  const box = await surface.boundingBox();
  if (!box) throw new Error("no game surface");
  const t0 = await page.evaluate(() => performance.now());
  const sampler = page.evaluate(async () => {
    const times: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 30_000)
      times.push(await new Promise<number>(requestAnimationFrame));
    return times;
  });
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    await page.evaluate(() => (window as unknown as GameWindow).__mozGame?.aim("perfect"));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.7);
    await page.waitForTimeout(600);
  }
  const times = await sampler;
  const run = await page.evaluate(() => {
    const w = window as unknown as { __long: number[]; __events: number[] };
    return {
      long: w.__long,
      events: w.__events,
      score: (window as unknown as GameWindow).__mozGame?.state().score ?? 0,
    };
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const gaps = times.slice(1).map((t, i) => t - (times[i] ?? t));
  const sorted = [...gaps].sort((a, b) => a - b);
  const p95 = Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 10) / 10;
  const fps = (1000 * gaps.length) / gaps.reduce((s, g) => s + g, 0);
  const longest = Math.max(0, ...run.long);
  const slowestTap = Math.max(0, ...run.events);
  info.annotations.push({
    type: "game trace",
    description: `score ${String(run.score)}, ${String(times.length)} frames from ${t0.toFixed(0)} ms, ${fps.toFixed(1)} fps, p95 ${p95.toFixed(1)} ms, long tasks ${String(run.long.length)} (max ${longest.toFixed(0)} ms), slowest tap ${slowestTap.toFixed(0)} ms`,
  });
  console.warn(
    `[game-trace] ${info.project.name} score ${String(run.score)} frames ${String(times.length)} fps ${fps.toFixed(1)} p95 ${p95.toFixed(1)} long ${String(run.long.length)}/${longest.toFixed(0)} tap ${slowestTap.toFixed(0)}`,
  );
  return { fps, p95, longest, slowestTap, score: run.score };
}

test("[P4-06] a 30 s game under 4× CPU: no long task over 65 ms, tap-to-paint ≤ 200 ms @perf", async ({
  page,
  signInAs,
  browserName,
}, testInfo) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  test.setTimeout(120_000);
  await signInAs("customer");
  const run = await throttledGame(page, testInfo);
  expect(run.score).toBeGreaterThanOrEqual(30); // it was really played, past the top speed's ramp
  expect(run.longest).toBeLessThanOrEqual(LONG_TASK_MS);
  expect(run.slowestTap).toBeLessThanOrEqual(200);
});

test("[P4-06] a 30 s game under 4× CPU: median ≥ 58 fps @fps", async ({
  page,
  signInAs,
  browserName,
}, testInfo) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  test.setTimeout(300_000);
  await signInAs("customer");
  const m = await medianFrameRate(testInfo, () => throttledGame(page, testInfo));
  expect(m.fps).toBeGreaterThanOrEqual(58);
});

test("[P4-06] no memory growth across 10 games (heap after GC ≤ game 1's + 1 MB)", async ({
  page,
  signInAs,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "heap snapshots need the Chromium DevTools protocol");
  test.setTimeout(120_000);
  await signInAs("customer");
  await openGame(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.enable");
  const heapAfterGc = async (): Promise<number> => {
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize } = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
    return usedSize;
  };
  let first = 0;
  for (let game = 1; game <= 10; game++) {
    await page.getByTestId(game === 1 ? "game-play" : "game-again").click();
    await page.waitForFunction(
      () => (window as unknown as GameWindow).__mozGame?.running() === true,
    );
    for (let i = 0; i < 5; i++) await tap(page, "perfect");
    await toGameOver(page);
    if (game === 1) first = await heapAfterGc();
  }
  const last = await heapAfterGc();
  test.info().annotations.push({
    type: "heap after GC",
    description: `game 1 ${String(first)} B, game 10 ${String(last)} B (Δ ${String(last - first)} B)`,
  });
  expect(last).toBeLessThanOrEqual(first + 1024 * 1024);
});
