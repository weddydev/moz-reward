import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { PNG } from "pngjs";
import { BODY, contrast } from "../../../src/styles/contrast";
import { AXE_TAGS, expect, test, testApiHeaders } from "../support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * C-319 (human, 17 Dec 2026): four small texts that sit on a gradient or a moving light, where axe can't work out
 * the background. Each is measured on the production build: its computed colour against every pixel drawn behind it,
 * with the endless loops held at 12 points, so the lightest moment counts. Chromium only (pixels of one engine).
 * The readings and a screenshot per page go to `.artifacts/contrast/`.
 */
const WIDTHS: Readonly<Record<string, readonly number[]>> = {
  pixel7: [320, 390],
  desktop1440: [1440],
};
const PHASES = 12;
const OUT = path.join(".artifacts", "contrast");
const SHOP = { status: "active", name: "Brew & Bloom Café", details: true, programme: "sample" };

type Rgb = readonly [number, number, number];

async function post<T>(page: Page, action: string, data: Record<string, unknown>): Promise<T> {
  const res = await page.request.post(`/api/test/${action}`, { data, headers: testApiHeaders() });
  expect(res.status(), action).toBe(200);
  return (await res.json()) as T;
}

async function open(page: Page, url: string): Promise<void> {
  expect((await page.goto(url))?.status(), url).toBe(200);
  await page.waitForFunction(
    () =>
      document.documentElement.hasAttribute("data-hydrated") &&
      !document.querySelector("[data-hydrating]"),
  );
}

/** Waits for the one-off animations, then holds every endless one at `phase` (0 to 1) of its loop. */
const hold = (page: Page, phase: number): Promise<void> =>
  page.evaluate(async (p) => {
    const loops = (a: Animation): boolean => a.effect?.getComputedTiming().iterations === Infinity;
    const until = performance.now() + 8_000;
    const frame = (): Promise<unknown> => new Promise((r) => requestAnimationFrame(r));
    while (
      document.getAnimations().some((a) => !loops(a) && a.playState === "running") &&
      performance.now() < until
    )
      await frame();
    for (const a of document.getAnimations().filter(loops)) {
      a.pause();
      a.currentTime = p * Number(a.effect?.getComputedTiming().duration ?? 0);
    }
    await frame();
    await frame();
  }, phase);

/** The worst contrast of `text` against the pixels behind it, over the loops' phases. */
async function worst(page: Page, text: Locator): Promise<number> {
  await text.scrollIntoViewIfNeeded();
  await hold(page, 0);
  const { colour, clip } = await text.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    const colour =
      getComputedStyle(el)
        .color.match(/[\d.]+/g)
        ?.map(Number) ?? [];
    return { colour, clip: { x: r.x, y: r.y, width: r.width, height: r.height } };
  });
  expect(colour, "an opaque sRGB colour").toHaveLength(3);
  // Only the glyphs go: what is drawn behind them stays.
  await text.evaluate((el) => {
    for (const e of [el, ...el.querySelectorAll<HTMLElement>("*")] as HTMLElement[]) {
      e.style.setProperty("transition", "none", "important");
      e.style.setProperty("color", "transparent", "important");
    }
  });
  let min = Infinity;
  for (let i = 0; i < PHASES; i += 1) {
    await hold(page, i / PHASES);
    const png = PNG.sync.read(await page.screenshot({ clip }));
    for (let p = 0; p < png.data.length; p += 4) {
      const bg: Rgb = [png.data[p] ?? 0, png.data[p + 1] ?? 0, png.data[p + 2] ?? 0];
      min = Math.min(min, contrast(colour as unknown as Rgb, bg));
    }
  }
  await text.evaluate((el) => {
    for (const e of [el, ...el.querySelectorAll<HTMLElement>("*")] as HTMLElement[]) {
      e.style.removeProperty("color");
      e.style.removeProperty("transition");
    }
  });
  return min;
}

/** Measures `text` (under the pointer with `hover`) at each of the project's widths, scans the page with axe and keeps the evidence. */
async function check(
  page: Page,
  project: string,
  name: string,
  text: Locator,
  hover = false,
): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  for (const width of WIDTHS[project] ?? []) {
    await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
    // The desktop rail opens under a resting pointer (KI-206).
    await page.mouse.move(width - 1, 1);
    await expect(text).toBeVisible();
    if (hover) await text.hover();
    const ratio = await worst(page, text);
    await hold(page, 0); // the colour fades back in
    await page.screenshot({ path: path.join(OUT, `${name}-${String(width)}.png`) });
    writeFileSync(path.join(OUT, `${name}-${String(width)}.txt`), `${ratio.toFixed(2)}\n`);
    expect.soft(ratio, `${name} at ${String(width)}`).toBeGreaterThanOrEqual(BODY);
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).exclude(".m-toast").analyze();
    const bad = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect
      .soft(
        bad.map((v) => v.id),
        `axe, ${name} at ${String(width)}`,
      )
      .toEqual([]);
  }
}

test.describe("[P5-09] small text on gradients and moving light is at least 4.5:1 (C-319)", () => {
  // 12 phases and an axe scan per text and width: 12–25 s on a quiet laptop, over the default 30 s in the full gate.
  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(({}, info) => {
    test.skip(!WIDTHS[info.project.name], "Chromium: pixel7 (320, 390) and desktop1440");
  });

  test("the Wallet's total label and the vault's goal", async ({ page, signInAs }, info) => {
    const { userId } = await signInAs("customer");
    const { shopId } = await post<{ shopId: string }>(page, "shop", {
      ...SHOP,
      memberUserId: userId,
      member: { purchaseCount: 9, progressGold: 720, lastVisitDaysAgo: 2, streakWeeks: 3 },
    });
    await open(page, "/wallet");
    const label = page.getByTestId("wallet-total").getByText("gold across 1 shop");
    await check(page, info.project.name, "wallet", label);
    await open(page, `/vault/${shopId}`);
    await check(page, info.project.name, "vault", page.getByText("/ 1,000", { exact: true }));
  });

  test("the description of the selected seller type, each in turn", async ({
    page,
    signInAs,
  }, info) => {
    const { userId } = await signInAs("customer");
    await post(page, "market-adult", { userId });
    await open(page, "/market/sell");
    const options = page.getByRole("radiogroup", { name: "Seller type" }).getByRole("radio");
    await expect(options).toHaveCount(2);
    for (const i of [0, 1]) {
      await options.nth(i).click();
      await expect(options.nth(i)).toHaveAttribute("aria-checked", "true");
      const detail = options.nth(i).locator("small");
      await check(page, info.project.name, `sell-${String(i)}`, detail);
    }
  });

  test("the description of the selected offer type", async ({ page, signInAs }, info) => {
    const { shopId } = await post<{ shopId: string }>(page, "shop", SHOP);
    await signInAs("owner", { shopId });
    await open(page, "/dashboard/offers/new");
    const chosen = page.getByTestId("offer-type").locator('[aria-checked="true"] small');
    await check(page, info.project.name, "offer", chosen);
  });

  test("admin: Close shop, and the red button of its dialog at rest and on hover", async ({
    page,
    signInAs,
  }, info) => {
    const { shopId } = await post<{ shopId: string }>(page, "shop", SHOP);
    await signInAs("admin_owner");
    await open(page, `/admin/shops/${shopId}`);
    await check(page, info.project.name, "close-shop", page.getByTestId("shop-close"));

    // Every other destructive button has the same fill: one in a dialog, on.
    await page.getByTestId("shop-close").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").first().fill("The owner asked us to close it.");
    const confirm = dialog.getByTestId(/-confirm$/);
    await expect(confirm).toBeEnabled();
    await check(page, info.project.name, "close-dialog", confirm);
    await check(page, info.project.name, "close-dialog-hover", confirm, true);
  });
});
