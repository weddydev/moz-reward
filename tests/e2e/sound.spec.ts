import { LONG_TASK_MS, throttleCpu } from "./support/cpu-throttle";
import { expect, test, testApiHeaders } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P0-11 on /dev/motion: audio is never touched before a user gesture, the toggle is respected, and haptics
 * are a no-op where the device has no vibration. What each sound plays is unit-tested (`sound.test.ts`).
 */
/** `closed`: contexts the page closed (a refused output switch, `sound.ts` `build`); `made - closed` are live. */
type Audio = { made: number; resumed: number; started: number; closed: number };

/** Counts AudioContext use from before any page script runs. */
async function watchAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __audio: Audio; AudioContext?: typeof AudioContext };
    w.__audio = { made: 0, resumed: 0, started: 0, closed: 0 };
    const Real = w.AudioContext;
    if (!Real) return;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        super(options);
        w.__audio.made += 1;
      }
      override resume(): Promise<void> {
        w.__audio.resumed += 1;
        return super.resume();
      }
      override close(): Promise<void> {
        w.__audio.closed += 1;
        return super.close();
      }
      override createOscillator(): OscillatorNode {
        const osc = super.createOscillator();
        const start = osc.start.bind(osc);
        osc.start = (when?: number) => {
          w.__audio.started += 1;
          start(when);
        };
        return osc;
      }
    };
  });
}
const audio = (page: Page): Promise<Audio> =>
  page.evaluate(() => (window as unknown as { __audio: Audio }).__audio);
/**
 * Live contexts: a machine with no output device (CI's runners) has its first, device-less context's switch
 * refused, so it is closed and a plain one built (fix-qa-1212); everywhere else one context is made.
 */
const live = async (page: Page): Promise<number> => {
  const a = await audio(page);
  return a.made - a.closed;
};

/**
 * Playwright's Windows WebKit build ships without Web Audio (`AudioContext` is undefined; Safari, Mac and
 * Linux WebKit and Chromium have it). There, a tap must stay silent without touching audio or throwing,
 * which is checked here; the playback assertions after it are skipped. Call it right after a tap that
 * would play.
 */
async function skipPlaybackWithoutWebAudio(page: Page): Promise<void> {
  if (await page.evaluate(() => typeof AudioContext !== "undefined")) return;
  await expect(page.getByTestId("sound-status")).toContainText("stayed silent");
  expect(await audio(page)).toEqual({ made: 0, resumed: 0, started: 0, closed: 0 });
  test.skip(true, "this browser build has no Web Audio: silent fallback checked, playback not");
}

async function openGallery(page: Page): Promise<void> {
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await expect(page.getByRole("button", { name: "Play credit" })).toBeEnabled();
}

test.describe("[P0-11] sound and haptics", () => {
  test("[P0-11] no audio before a gesture; the first tap unlocks and plays; each name plays", async ({
    page,
  }) => {
    await watchAudio(page);
    await openGallery(page);
    // Loaded, hydrated, scrolled: still no AudioContext (no autoplay warning to trigger).
    await page.getByRole("heading", { name: "Sound and haptics" }).scrollIntoViewIfNeeded();
    expect(await audio(page)).toEqual({ made: 0, resumed: 0, started: 0, closed: 0 });

    const status = page.getByTestId("sound-status");
    await page.getByRole("button", { name: "Play credit" }).click();
    await skipPlaybackWithoutWebAudio(page);
    await expect(status).toHaveText("Played the credit sound.");
    // A sound asked for inside the unlocking tap starts as soon as the context is awake.
    await expect.poll(async () => (await audio(page)).started).toBe(2);
    expect(await live(page)).toBe(1);

    for (const [name, voices] of [
      ["reward", 6],
      ["tick", 1],
      ["arrival", 1],
    ] as const) {
      const before = (await audio(page)).started;
      await page.getByRole("button", { name: `Play ${name}` }).click();
      await expect(status).toHaveText(`Played the ${name} sound.`);
      await expect.poll(async () => (await audio(page)).started - before).toBe(voices);
    }
    expect(await live(page), "one AudioContext for the page").toBe(1);
  });

  test("[P0-11] the toggle is respected: off is silent (no context at all), on again plays", async ({
    page,
  }) => {
    await watchAudio(page);
    await openGallery(page);
    const toggle = page.getByRole("switch", { name: "Sounds and haptics" });
    const status = page.getByTestId("sound-status");
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await page.getByRole("button", { name: "Play tick" }).click();
    await expect(status).toHaveText("The tick sound stayed silent.");
    await page.getByRole("button", { name: "Vibrate: press" }).click();
    await expect(status).toContainText("No vibration for press");
    // (The tap on the toggle itself was a gesture with sounds still on, so a context may exist: silent.)
    expect((await audio(page)).started).toBe(0);

    // The choice survives a reload (stored per device), and still nothing touches audio.
    await page.reload();
    await expect(page.getByRole("button", { name: "Play credit" })).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await page.getByRole("button", { name: "Play tick" }).click();
    await expect(status).toHaveText("The tick sound stayed silent.");
    expect(await audio(page)).toEqual({ made: 0, resumed: 0, started: 0, closed: 0 });

    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.getByRole("button", { name: "Play tick" }).click();
    await skipPlaybackWithoutWebAudio(page);
    await expect(status).toHaveText("Played the tick sound.");
    await expect.poll(async () => (await audio(page)).started).toBe(1);
    expect(await live(page)).toBe(1);
  });

  test("[P0-11] haptics: the design's pattern where the device vibrates, a quiet no-op elsewhere", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __vibrated: unknown[] };
      w.__vibrated = [];
      if (window.sessionStorage.getItem("no-vibrate")) {
        Reflect.deleteProperty(Navigator.prototype, "vibrate");
        return;
      }
      Object.defineProperty(Navigator.prototype, "vibrate", {
        configurable: true,
        value: (pattern: unknown) => {
          w.__vibrated.push(pattern);
          return true;
        },
      });
    });
    await openGallery(page);
    const status = page.getByTestId("sound-status");
    await page.getByRole("button", { name: "Vibrate: credit" }).click();
    await expect(status).toHaveText("Vibrated: credit.");
    await page.getByRole("button", { name: "Vibrate: reward" }).click();
    await expect(status).toHaveText("Vibrated: reward.");
    expect(
      await page.evaluate(() => (window as unknown as { __vibrated: unknown[] }).__vibrated),
    ).toEqual([
      [18, 40, 18],
      [30, 50, 30, 50, 60],
    ]);

    await page.evaluate(() => {
      window.sessionStorage.setItem("no-vibrate", "1");
    });
    await page.reload();
    await expect(page.getByRole("button", { name: "Play credit" })).toBeEnabled();
    await page.getByRole("button", { name: "Vibrate: press" }).click();
    await expect(status).toContainText("No vibration for press");
  });
});

/**
 * fix-qa-1212 Customer 2 ("a small frame lag entering a shop"): the first tap of a visit is usually a Wallet card,
 * and the sound unlock then built the browser's first AudioContext as soon as the shop's pour ended, one 150–180 ms
 * task at 4× CPU (the trace's only long task: `new AudioContext` opening the output device), which stalled the
 * ingot's wave and any scroll. Now the context starts with no output device and switches to the default one off
 * the main thread (`src/lib/sound.ts` `build`). Judged from the shop content's arrival (the navigation's own commit
 * is `wipe.spec`'s) to 3 s after the tap, which covers the deferred build.
 */
test("[P1-15] (fix-qa-1212) entering a shop with the visit's first tap: the first AudioContext costs no long task, and sound still works @perf", async ({
  page,
  signInAs,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CPU throttling is a Chromium DevTools feature");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const w = window as unknown as {
      __ctx: { ms: number; ctx: AudioContext }[];
      AudioContext?: typeof AudioContext;
    };
    w.__ctx = [];
    const Real = w.AudioContext;
    if (!Real) return;
    w.AudioContext = class extends Real {
      constructor(options?: AudioContextOptions) {
        const t0 = performance.now();
        super(options);
        w.__ctx.push({ ms: performance.now() - t0, ctx: this });
      }
    };
  });
  const me = await signInAs("customer");
  const res = await page.request.post("/api/test/shop", {
    data: {
      status: "active",
      name: "Brew & Bloom Café",
      programme: true,
      details: true,
      memberUserId: me.userId,
      member: { purchaseCount: 12, progressGold: 720, ingotsCompleted: 1, lastVisitDaysAgo: 2 },
    },
    headers: testApiHeaders(),
  });
  expect(res.ok()).toBe(true);
  const shopId = ((await res.json()) as { shopId: string }).shopId;
  const card = page.getByTestId("wallet-card").first();
  // Warm the shop route (its code and data) without a gesture, so the trace measures the visit's first tap.
  await page.goto(`/shops/${shopId}`);
  await page.goto("/wallet");
  await expect(card).toBeVisible();
  await throttleCpu(page, test.info());
  await page.evaluate(() => {
    const w = window as unknown as { __long: { start: number; ms: number }[]; __in?: number };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push({ start: e.startTime, ms: e.duration });
    }).observe({ type: "longtask", buffered: false });
    // A MutationObserver callback runs at the end of the inserting task: the stamp falls inside the commit.
    const m = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="member-shop-name"]')) return;
      w.__in = performance.now();
      m.disconnect();
    });
    m.observe(document.body, { childList: true, subtree: true });
  });
  const tap = await page.evaluate(() => performance.now());
  await card.click({ position: { x: 60, y: 24 } });
  await expect(page.getByTestId("member-shop-name")).toHaveText("Brew & Bloom Café", {
    timeout: 15_000,
  });
  // The deferred build: at the first idle moment with no finite animation playing (after the pour).
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ctx: unknown[] }).__ctx.length), {
      timeout: 12_000,
    })
    .toBeGreaterThanOrEqual(1);
  await page.waitForFunction((t) => performance.now() - t > 3000, tap);
  const r = await page.evaluate(() => {
    const w = window as unknown as {
      __long: { start: number; ms: number }[];
      __in: number;
      __ctx: { ms: number; ctx: AudioContext & { sinkId?: unknown } }[];
    };
    const made = w.__ctx[0];
    return {
      inAt: w.__in,
      long: w.__long,
      ctorMs: made?.ms ?? Number.NaN,
      state: made?.ctx.state,
      sink: made?.ctx.sinkId,
    };
  });
  const commit = (t: { start: number; ms: number }): boolean =>
    t.start < r.inAt + 1 && r.inAt <= t.start + t.ms + 1;
  const judged = r.long.filter((t) => !commit(t) && t.start >= r.inAt - 1);
  const trace = `shop in ${String(Math.round(r.inAt - tap))} ms; AudioContext constructor ${r.ctorMs.toFixed(1)} ms; long tasks ${JSON.stringify(r.long.map((t) => `${String(Math.round(t.start - tap))}+${String(Math.round(t.ms))}`))} ms after the tap`;
  test.info().annotations.push({ type: "shop entry trace", description: trace });
  console.warn(`[shop-entry-trace] ${trace}`);
  expect(r.ctorMs, "the constructor opens no output device").toBeLessThan(LONG_TASK_MS / 2);
  // Still a working context: switched to the default output and running (the tap's sticky activation). Where the
  // machine has no output device (CI's runners, the Linux browser container) the switch is refused: that context
  // is closed and a plain one built at once, which pays the old cost there, so the long tasks are judged only
  // where the switch landed (a real device always has an output).
  const ctxState = (i: number): Promise<string> =>
    page.evaluate((n) => {
      const c = (window as unknown as { __ctx: { ctx: AudioContext & { sinkId?: unknown } }[] })
        .__ctx[n]?.ctx;
      return `${String(c?.state)}|${JSON.stringify(c?.sinkId)}`;
    }, i);
  await expect.poll(() => ctxState(0)).toMatch(/^(running\|""|closed\|.*)$/);
  const first = await ctxState(0);
  test.info().annotations.push({ type: "output switch", description: first });
  if (first.startsWith("closed")) {
    console.warn("[shop-entry-trace] no output device here: plain fallback, long tasks not judged");
    await expect.poll(() => ctxState(1)).toMatch(/^running\|/);
    return;
  }
  expect(Math.max(0, ...judged.map((t) => t.ms))).toBeLessThanOrEqual(LONG_TASK_MS);
});
