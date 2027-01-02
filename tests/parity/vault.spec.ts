import { expect, type Page, test } from "@playwright/test";
import { diffRatio } from "./support/diff";
import { fireTimed, freezeTimed, holdNew, openForMotion, referenceUrl } from "./support/motion";
import { attachPair, capture, keepForSet } from "./support/reference";
import { PARITY_PARTS, parityLimit, parityWhy } from "../../src/features/dev/molten/parity-parts";

/**
 * Gold Vault parity (PD-10): the reference vault against the app's (`/dev/molten`: `GoldVault`, `IngotPour`,
 * `RewardUnlocked`, `RedeemCode`), driven the same way on both under the paused page clock: 1 s into the first-view pour (stamp shown), at rest after
 * it, mid-pour (500 ms into "Add a visit"), full (100 ms after "Fill the vault" lands, glint and
 * stream fade running), unlocked (the reward moment at rest) and redeemed (the code's digits and countdown).
 * The reference's pour is a requestAnimationFrame tween on the page clock; the app's is Web Animations, which run
 * on the real timeline: each capture pauses every animation at its own age (`freezeTimed`), and between moments
 * `release` lets the app's paused animations finish so its own steps (landing, unlock) follow.
 */
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;
/** At rest (nothing moving): the static limit; moving frames: the frame limit (PD-01). */
const REST_DIFF = 0.01;
const FRAME_DIFF = 0.02;
/**
 * The first-view frame only (CLAUDE.md "small overshoots"): Linux Chromium read it 2.02–2.03% at 390, and 2.21–2.22%
 * since the "/ 1,000" is ink-2, not the reference's ink-3, which is below AA contrast (C-319, DECISIONS 17 Dec).
 */
const FIRST_VIEW_DIFF = 0.0235;

const vault = PARITY_PARTS.find((p) => p.name === "vault");
const reward = PARITY_PARTS.find((p) => p.name === "reward");

/** The vault's buttons, the same on both pages (Add a visit, Fill the vault; Redeem inside the reward card). */
const ADD = "button:not([data-parity])";
const FILL = '[data-parity="orbit-button"]';

/** Polls `test` on the page from Node (under the paused page clock in-page polling never runs). */
async function until(page: Page, what: string, test: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await page.evaluate(test))) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Waits until the page has answered its view observers for where it is scrolled now. An IntersectionObserver is
 * answered only when the page draws a frame, and CI's Linux WebKit can go seconds without one (KI-10), so a time
 * limit from the scroll measures the runner, not the page (KI-505). An observer added now is answered in the next
 * drawn frame, after the page's own older ones; no frame at all ends in the test's own time limit.
 */
async function viewAnswered(page: Page, ingot: string): Promise<void> {
  await page.evaluate(
    (sel) =>
      new Promise<void>((done, fail) => {
        const el = document.querySelector(sel);
        if (!el) {
          fail(new Error(`no ingot: ${sel}`));
          return;
        }
        const io = new IntersectionObserver(
          (entries) => {
            io.disconnect();
            if (entries.some((e) => e.isIntersecting)) done();
            else fail(new Error(`a frame was drawn with the ingot out of view: ${sel}`));
          },
          { threshold: 0.45 },
        );
        io.observe(el);
      }),
    ingot,
  );
}

/**
 * Both pages, the same page-clock time. The clock belongs to the browser context, which both pages share: it runs
 * once per context (once per page ran it twice, so "500 ms into the pour" was 1,000 ms on both).
 */
async function run(pages: readonly Page[], ms: number): Promise<void> {
  const clocks = new Map(pages.map((p) => [p.context(), p] as const));
  for (const p of clocks.values()) await p.clock.runFor(ms);
}

/**
 * Lets paused animations go on: those past their end finish (their `finished` resolves, so the app's pour lands),
 * the others play on (a paused one at its end would otherwise rewind on `play()`). The ones `freezeTimed` paused
 * at their end with `fill: none` (the pour's fill, stream and glint) are no longer in `document.getAnimations()`,
 * so its own list is read too.
 */
async function release(page: Page): Promise<void> {
  await holdNew(page, false);
  await page.evaluate(() => {
    const frozen: unknown = Reflect.get(window, "__frozen");
    const kept = Array.isArray(frozen) ? (frozen as Animation[]) : [];
    for (const a of new Set([...document.getAnimations(), ...kept])) {
      if (a.playState !== "paused") continue;
      const end = a.effect?.getComputedTiming().endTime;
      if (typeof end === "number" && Number.isFinite(end) && Number(a.currentTime) >= end)
        a.finish();
      else a.play();
    }
  });
}

/**
 * The reference starts its glint on the first frame after its tween reaches the level (up to 16 ms late), the
 * app's Web Animation exactly when the fill ends: 100 ms into the fast ease-out that frame is ~15 device px (2.08%
 * at 1440). Judges the glint at the same age on both: the app's set to the reference's own time.
 */
async function alignGlint(ref: Page, page: Page): Promise<void> {
  const age = await ref.evaluate(() =>
    Number(document.querySelector("#glintR")?.getAnimations()[0]?.currentTime ?? Number.NaN),
  );
  await page.evaluate((a0) => {
    const a = document
      .querySelector('[data-parity="vault"] [data-ingot-part="glint"]')
      ?.getAnimations()[0];
    if (a && Number.isFinite(a0)) a.currentTime = (a.effect?.getComputedTiming().delay ?? 0) + a0;
  }, age);
}

/** Probe (scratch branch only): the reference's liquid and the time of its last drawn frame. */
const seenNow = (): { y: string; frame: number } => ({
  y: document.querySelector<SVGGElement>("#liquid")?.style.transform ?? "",
  frame: Math.round(Number(document.timeline.currentTime)),
});

/** The app's pour has landed and nothing waits (the reference's tween ends on the page clock). */
const appLanded = (): boolean =>
  document.querySelector('[data-parity="vault"] .ingot-pour')?.getAttribute("data-ingot-state") ===
  "done";

/**
 * Presses `target` on both pages and waits, in real time with the page clock still, until the app's pour has begun.
 * React renders the press in a later task the page clock doesn't hold: on a slow runner `run` went ahead of it, and
 * the app's pour was born up to a second late on the page clock (KI-505).
 */
async function pressPour(ref: Page, page: Page, target: string): Promise<void> {
  for (const p of [ref, page]) await fireTimed(p, "vault", target);
  await until(
    page,
    "the app's pour starts after the press",
    () =>
      document
        .querySelector('[data-parity="vault"] .ingot-pour')
        ?.getAttribute("data-ingot-state") === "run",
  );
}

async function compare(
  ref: Page,
  page: Page,
  part: "vault" | "reward",
  state: string,
  limit: number,
): Promise<void> {
  const spec = part === "vault" ? vault : reward;
  if (!spec) throw new Error(`${part} part missing`);
  const browser = page.context().browser()?.browserType().name() ?? "";
  const max = parityLimit(spec, browser, limit);
  const a = await capture(ref, part);
  const b = await capture(page, part);
  const d = diffRatio(a, b);
  const name = `${part}-${state}-${String(page.viewportSize()?.width ?? 0)}`;
  keepForSet(name, a, b, d.ratio, max);
  if (d.ratio > max) await attachPair(name, a, b);
  expect(d.ratio, `${name}: ${d.why ?? ""} ${parityWhy(spec, browser)}`).toBeLessThanOrEqual(max);
}

test.describe("[PD-10] Gold Vault parity", () => {
  // Two pages through five moments, each with real-time waits for the app's animations to land.
  test.describe.configure({ timeout: 180_000 });

  for (const vp of VIEWPORTS) {
    test(`[PD-10] the vault at rest, mid-pour, full, unlocked and redeemed matches the reference at ${String(vp.width)}`, async ({
      page,
      context,
    }) => {
      const ref = await context.newPage();
      await openForMotion(ref, referenceUrl, vp.width, vp.height);
      await openForMotion(page, "/dev/molten", vp.width, vp.height);
      const both = [ref, page] as const;
      // Each timed moment holds new animations from its trigger to its freeze (`holdNew`, KI-225): on CI the first
      // view's real time outran the reference's 220 ms stream fade and both stamps (3.6% against 2.2%).
      for (const p of both) await holdNew(p, true);

      // Rest: scrolled into view, the first-view pour (200 ms + 900 ms) and its glint run out.
      for (const p of both) await capture(p, "vault");
      const before = await ref.evaluate(seenNow);
      const t0 = Date.now();
      await viewAnswered(ref, "#ingot");
      const t1 = Date.now();
      const after = await ref.evaluate(seenNow);
      await viewAnswered(page, '[data-parity="vault"] .ingot-pour');
      console.warn(
        `PROBE fixed ${String(vp.width)} ref=${String(t1 - t0)}ms app=${String(Date.now() - t1)}ms before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
      );
      await until(
        ref,
        "the reference's pour starts empty",
        () =>
          document.querySelector<SVGGElement>("#liquid")?.style.transform === "translateY(182px)",
      );
      await until(
        page,
        "the app's pour starts",
        () =>
          document.querySelector('[data-parity="vault"] .ingot-pour[data-ingot-state="run"]') !==
          null,
      );
      // First view, 1 s into the pour (after its 200 ms wait): landed at 720 (the count still), the "+720" stamp
      // fully shown, the stream fading, the glint 100 ms in. Not mid-fill: there the reference's frame-snapped tween
      // (a few ms off the exact time) reads as another count in large digits (2.4–2.6%).
      await run(both, 1_200);
      for (const p of both) await freezeTimed(p);
      await alignGlint(ref, page);
      // 2.35%, not 2%: the darker "/ 1,000" (C-319) adds about 0.2, and without it this frame read 2.02–2.03% at 390
      // on CI's Linux Chromium (3/3; 1.9x% on the Mac, 1440 under
      // 2% everywhere), the stream's fade and the stamp's edges rasterising a little differently (DECISIONS 24 Nov).
      await compare(ref, page, "vault", "first-view", FIRST_VIEW_DIFF);
      for (const p of both) await release(p);
      await run(both, 1_300);
      for (const p of both) await freezeTimed(p, true);
      await compare(ref, page, "vault", "rest", REST_DIFF);

      // Mid-pour: 500 ms into "Add a visit" (720 → 800 in 1 s: the stream, the "+80" stamp, 760 on the count).
      for (const p of both) await release(p);
      await until(page, "the app's first pour lands", appLanded);
      for (const p of both) await holdNew(p, true);
      await pressPour(ref, page, ADD);
      await run(both, 500);
      for (const p of both) await freezeTimed(p);
      await compare(ref, page, "vault", "mid-pour", FRAME_DIFF);

      // Full: "Fill the vault" (800 → 1,000 in 1.5 s), 100 ms after it lands: stream fading, glint crossing.
      for (const p of both) await release(p);
      await run(both, 1_500);
      await until(page, "the app's add lands", appLanded);
      for (const p of both) await holdNew(p, true);
      await pressPour(ref, page, FILL);
      await run(both, 1_600);
      for (const p of both) await freezeTimed(p);
      await alignGlint(ref, page);
      await compare(ref, page, "vault", "full", FRAME_DIFF);

      // Unlocked: 250 ms after landing the reward moment starts (rays, lift, ring, card flip, toast); at rest.
      for (const p of both) await release(p);
      await until(page, "the app's fill lands", appLanded);
      await run(both, 300);
      await until(
        ref,
        "the reference's reward",
        () => !document.querySelector<HTMLElement>("#reward")?.hidden,
      );
      await until(
        page,
        "the app's reward",
        () => document.querySelector('[data-parity="reward"]') !== null,
      );
      await run(both, 3_000);
      for (const p of both) await freezeTimed(p, true);
      await compare(ref, page, "vault", "unlocked", REST_DIFF);
      await compare(ref, page, "reward", "unlocked", REST_DIFF);

      // Redeemed: the code 320 ms after the press, its digits flipped in and the countdown 1.2 s on (14:59).
      for (const p of both) await release(p);
      for (const p of both) await fireTimed(p, "reward", "button");
      await run(both, 320);
      await until(ref, "the reference's code", () => document.querySelector(".digits") !== null);
      await until(
        page,
        "the app's code",
        () => document.querySelector('[data-testid="redeem-code"]') !== null,
      );
      await run(both, 1_200);
      for (const p of both) await freezeTimed(p, true);
      await compare(ref, page, "reward", "redeemed", REST_DIFF);
      await compare(ref, page, "vault", "redeemed", REST_DIFF);
    });
  }

  // Passive: only looks, as the old check did, so a late answer and its frames are seen as they come.
  for (const n of [1, 2, 3]) {
    test(`[PD-10] probe ${String(n)}: when the reference answers its view observer at 1440`, async ({
      page,
      context,
    }) => {
      const ref = await context.newPage();
      await openForMotion(ref, referenceUrl, 1440, 900);
      await openForMotion(page, "/dev/molten", 1440, 900);
      for (const p of [ref, page]) await holdNew(p, true);
      await capture(ref, "vault");
      const shot = await ref.evaluate(seenNow);
      await capture(page, "vault");
      const t0 = Date.now();
      let now = await ref.evaluate(seenNow);
      const frames = [[0, now.frame]];
      while (now.y !== "translateY(182px)" && Date.now() - t0 < 30_000) {
        await new Promise((r) => setTimeout(r, 50));
        now = await ref.evaluate(seenNow);
        if (now.frame !== frames.at(-1)?.[1]) frames.push([Date.now() - t0, now.frame]);
      }
      const late = Date.now() - t0;
      let own = "";
      if (now.y !== "translateY(182px)") {
        await viewAnswered(ref, "#ingot");
        own = `own after ${String(Date.now() - t0 - late)}ms ${JSON.stringify(await ref.evaluate(seenNow))}`;
      }
      console.warn(
        `PROBE passive late=${String(late)}ms shot=${JSON.stringify(shot)} y=${now.y} frames=${String(frames.length)} ${JSON.stringify(frames.slice(0, 12))} ${own}`,
      );
    });
  }
});
