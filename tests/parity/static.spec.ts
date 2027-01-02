import { expect, type Page, test } from "@playwright/test";
import { diffRatio } from "./support/diff";
import { fire, settleIntro, TRIGGERS } from "./support/motion";
import {
  attachPair,
  keepForSet,
  capture,
  edgesDrawn,
  freezeAt,
  instantScroll,
  REFERENCE_PATH,
  seedRandom,
  offline,
  serveReference,
  staleEdges,
} from "./support/reference";
import { PARITY_PARTS, parityLimit, parityWhy } from "../../src/features/dev/molten/parity-parts";

/**
 * Static parity (PD-01): every `data-parity` part at rest, animations paused, FX canvas hidden; `/dev/molten`
 * against the reference, same browser and OS, page to page (no baselines). ≤ 1% of pixels may differ.
 */
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const MAX_DIFF = 0.01;

async function open(page: Page, url: string, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await seedRandom(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(url);
  await instantScroll(page);
  await page.evaluate(() => document.fonts.ready);
  await edgesDrawn(page);
}

async function shot(page: Page, part: string): Promise<Buffer> {
  await freezeAt(page, "rest");
  return capture(page, part);
}

const required = PARITY_PARTS.filter((p) => p.status === "required");
/** Required parts with a spec of their own (the Gold Vault and its reward card: tests/parity/vault.spec.ts). */
const atRest = required.filter((p) => p.ownSpec !== true);
const pending = PARITY_PARTS.filter((p) => p.status === "pending");

test.describe("[PD-01] static parity", () => {
  test.beforeEach(async ({ page }) => {
    await serveReference(page);
  });

  test("[PD-01] pending parts are listed (each PD task makes its own parts required)", () => {
    test.info().annotations.push({
      type: "pending parts",
      description: pending.map((p) => `${p.name} (${p.task})`).join(", "),
    });
    expect(required.length + pending.length).toBe(PARITY_PARTS.length);
  });

  test("[PD-01] self-test: a gilded edge drawn for an older card size is waited for (KI-136)", async ({
    page,
  }) => {
    await open(page, REFERENCE_PATH, 1440, 900);
    const before = await shot(page, "molten-button");
    // The fonts' late reflow, held still: the edge of a card 21 px taller, and nothing left to redraw it (the
    // page's own first ResizeObserver delivery, late in WebKit, has come by the time this one does).
    await page.evaluate(
      () =>
        new Promise<void>((done, fail) => {
          const card = document.querySelector('[data-parity="molten-button"]')?.closest(".tile");
          const svg = card?.querySelector("svg.seam");
          if (!card || !svg) {
            fail(new Error("no card edge"));
            return;
          }
          const ro = new ResizeObserver(() => {
            ro.disconnect();
            const [w, h] = [card.clientWidth, card.clientHeight + 21];
            svg.setAttribute("viewBox", `0 0 ${String(w)} ${String(h)}`);
            for (const p of svg.querySelectorAll(":scope > path:nth-of-type(n+5)"))
              p.setAttribute("d", `M${String(w - 20)} ${String(h - 1.2)} H${String(w - 1.2)}`);
            done();
          });
          ro.observe(card);
        }),
    );
    expect(await staleEdges(page)).toBe(1);
    expect(diffRatio(before, await shot(page, "molten-button")).ratio).toBeGreaterThan(0);
    // A real resize: the page's own ResizeObserver redraws, and the harness waits for it.
    // `min-height`: the card beside it sets the row's height, so more content alone would not resize this one.
    const minHeight = (taller: number) =>
      page.evaluate((px) => {
        const card = document
          .querySelector('[data-parity="molten-button"]')
          ?.closest<HTMLElement>(".tile");
        if (card) card.style.minHeight = px ? `${String(card.offsetHeight + px)}px` : "";
      }, taller);
    await minHeight(40);
    await edgesDrawn(page);
    await minHeight(0);
    await edgesDrawn(page);
    expect(await staleEdges(page)).toBe(0);
    expect(diffRatio(before, await shot(page, "molten-button")).ratio).toBe(0);
  });

  for (const vp of VIEWPORTS) {
    test(`[PD-01] self-test at ${String(vp.width)}: the reference against itself is 0, a 3 px offset fails`, async ({
      page,
      context,
    }) => {
      const other = await context.newPage();
      await serveReference(other);
      await open(page, REFERENCE_PATH, vp.width, vp.height);
      await open(other, REFERENCE_PATH, vp.width, vp.height);
      // Offline: the reference copy and its fonts come from this machine only.
      expect(offline.get(page)).toEqual([]);
      expect(offline.get(other)).toEqual([]);
      for (const part of ["heart-toggle", "molten-button", "tabs"]) {
        const a = await shot(page, part);
        const b = await shot(other, part);
        const same = diffRatio(a, b);
        // Both pictures go into the report (KI-136): a difference here is the harness's own, and gone on a retry.
        if (same.ratio > 0) await attachPair(`self-${part}-${String(vp.width)}`, a, b);
        expect(same.ratio, `${part}: ${same.why ?? ""}`).toBe(0);
      }
      await other.addStyleTag({ content: '[data-parity="heart-toggle"] > *{translate:3px 0}' });
      const moved = diffRatio(await shot(page, "heart-toggle"), await shot(other, "heart-toggle"));
      expect(moved.ratio).toBeGreaterThan(MAX_DIFF);
    });

    for (const part of atRest) {
      test(`[${part.task}] ${part.title} matches the reference at ${String(vp.width)}`, async ({
        page,
        context,
      }) => {
        const ref = await context.newPage();
        await serveReference(ref);
        await open(ref, REFERENCE_PATH, vp.width, vp.height);
        await open(page, "/dev/molten", vp.width, vp.height);
        // A part that only exists once something shows it (the toast) is shown first, then stilled at rest.
        if (TRIGGERS[part.name]?.waitFor) {
          await fire(ref, part.name);
          await fire(page, part.name);
        }
        // The intro plays once on load: both are skipped to its rest frame (PD-09).
        if (part.name === "intro") {
          await settleIntro(ref);
          await settleIntro(page);
        }
        const a = await shot(ref, part.name);
        const b = await shot(page, part.name);
        const d = diffRatio(a, b);
        const browser = page.context().browser()?.browserType().name() ?? "";
        const max = parityLimit(part, browser, MAX_DIFF, "static");
        keepForSet(`${part.name}-${String(vp.width)}`, a, b, d.ratio, max);
        if (d.ratio > max) await attachPair(`${part.name}-${String(vp.width)}`, a, b);
        expect(d.ratio, `${d.why ?? ""} ${parityWhy(part, browser, "static")}`).toBeLessThanOrEqual(
          max,
        );
      });
    }
  }
});
