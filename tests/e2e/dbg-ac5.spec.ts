import { expect, test } from "./support/test";
import type { Page } from "@playwright/test";

/**
 * P0-10 step B on /dev/motion: popover (AC 8), stagger (AC 7), reduced motion for the primitives (AC 5) and
 * the gallery itself (AC 9). Animations are read from `getAnimations()` on the element while they run.
 */

async function openGallery(page: Page): Promise<void> {
  await page.goto("/dev/motion");
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  // The root layout sets <html data-hydrated> from its own boundary, which can hydrate before the page
  // segment; a click in that gap does nothing (CI 43086119817: "popover" read 0 animations). This button is
  // disabled until the demos themselves hydrate.
  await expect(page.getByRole("button", { name: "Open modal", exact: true })).toBeEnabled();
}

type Probe = { n: number; late: boolean; info: unknown };

/** Scratch (not for main): the AC5 read, with the element's state whenever it finds no animation. */
async function probe(page: Page, buttonText: string, selector: string): Promise<Probe> {
  return page.evaluate(
    async ({ buttonText, selector }) => {
      const button = [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === buttonText,
      );
      if (!button) throw new Error(`no button "${buttonText}"`);
      const old = new Set(document.querySelectorAll(selector));
      const fresh = (): HTMLElement[] =>
        [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => !old.has(el));
      const hold = new CSSStyleSheet();
      hold.replaceSync("*, *::before, *::after { animation-play-state: paused !important; }");
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, hold];
      const t0 = performance.now();
      button.click();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      let targets = fresh();
      let late = false;
      if (targets.length === 0) {
        late = true;
        targets = await new Promise<HTMLElement[]>((resolve) => {
          const observer = new MutationObserver(() => {
            const found = fresh();
            if (found.length === 0) return;
            observer.disconnect();
            resolve(found);
          });
          observer.observe(document.body, { childList: true, subtree: true });
          setTimeout(() => {
            observer.disconnect();
            resolve(fresh());
          }, 5_000);
        });
      }
      const count = (): number => targets.reduce((sum, el) => sum + el.getAnimations().length, 0);
      const n = count();
      const state = (): unknown => {
        const el = targets[0];
        if (!el) return "no target";
        const cs = getComputedStyle(el);
        const hiddenBy: string[] = [];
        for (let p: HTMLElement | null = el; p; p = p.parentElement) {
          const s = getComputedStyle(p);
          if (s.display === "none" || p.hidden || s.contentVisibility !== "visible")
            hiddenBy.push(`${p.tagName}#${p.id}.${p.className.slice(0, 30)}:${s.display}`);
        }
        return {
          ms: Math.round(performance.now() - t0),
          anims: count(),
          docAnims: document.getAnimations().length,
          connected: el.isConnected,
          display: cs.display,
          name: cs.animationName,
          duration: cs.animationDuration,
          play: cs.animationPlayState,
          opacity: cs.opacity,
          hiddenBy,
          reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
          attr: document.documentElement.getAttribute("data-reduce-motion"),
          sheets: document.styleSheets.length,
          adopted: document.adoptedStyleSheets.length,
          pendingLinks: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
            .filter((l) => !l.sheet)
            .map((l) => l.href.slice(-40)),
          timeline: document.timeline.currentTime,
          targets: targets.length,
        };
      };
      let info: unknown = null;
      if (n === 0) {
        const now = state();
        await new Promise((r) => setTimeout(r, 0));
        const task = state();
        await new Promise((r) => setTimeout(r, 200));
        info = { now, task, later: state() };
      }
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== hold);
      return { n, late, info };
    },
    { buttonText, selector },
  );
}

for (const how of ["system", "toggle"] as const) {
  test(`[P0-10] AC5 probe (${how})`, async ({ page }) => {
    test.setTimeout(150_000);
    if (how === "system") await page.emulateMedia({ reducedMotion: "reduce" });
    else
      await page.addInitScript(() => {
        window.localStorage.setItem("moz:motion", "reduce");
      });
    const out = { popover: 0, modal: 0, stagger: 0, late: 0, rounds: 0 };
    const empty: unknown[] = [];
    const until = Date.now() + 55_000;
    for (let load = 0; load < 6 && Date.now() < until; load++) {
      await openGallery(page);
      for (let i = 0; i < 6 && Date.now() < until; i++) {
        out.rounds++;
        for (const [what, button, selector] of [
          ["popover", "Open popover", ".popover"],
          ["modal", "Open modal", ".overlay .overlay-panel, .overlay .overlay-backdrop"],
          ["stagger", "8 items", '[data-demo="stagger"] > li'],
        ] as const) {
          const r = await probe(page, button, selector);
          if (r.late) out.late++;
          if (r.n === 0) {
            out[what]++;
            empty.push({ what, load, i, late: r.late, info: r.info });
          }
          if (what === "stagger") continue;
          await page.keyboard.press("Escape");
          await expect(page.locator(what === "popover" ? ".popover" : ".overlay")).toHaveCount(0, {
            timeout: 15_000,
          });
        }
      }
    }
    console.warn(`AC5PROBE ${how} ${JSON.stringify(out)}`);
    for (const e of empty.slice(0, 4)) console.warn(`AC5EMPTY ${how} ${JSON.stringify(e)}`);
    expect(empty.length, "reads with no animation").toBe(0);
  });
}
