import AxeBuilder from "@axe-core/playwright";
import { markupProblems, smallTargets } from "./markup-checks";
import { AXE_TAGS, expect } from "../support/test";
import type { Locator, Page } from "@playwright/test";

/**
 * P5-09 step B: what a keyboard user meets on a page (plan docs/plans/p5-09.md §7). Real Tab, Enter and Escape
 * presses, no pointer. Used by the axe sweep (every page, and the dialogs it can open) and by the keyboard journeys.
 */

/** A focus that moved may still be scrolling into view, or its ring fading in. */
const SETTLE_FOCUS_MS = 2_000;
/** More Tab presses than any page has stops: past it the page is a trap or never ends. */
const MAX_STOPS = 400;
const OPEN_MS = 15_000;

type Step = {
  /** What has focus, for a failure's message; null on `<body>` (past the last stop, or lost). */
  on: string | null;
  /** It had focus before in this walk: the walk has come round. */
  again: boolean;
  problem: string | null;
};

/**
 * Looks at the element that has focus: it shows a ring (its own outline, or one drawn for it by a wrapper, a
 * pseudo-element or the control painted over a native input) and some of it is on screen with nothing on top
 * (WCAG 2.4.7, 2.4.11). `quiet` names elements that take focus from script only and draw no ring by design.
 */
async function look(page: Page): Promise<Step> {
  return page.evaluate(async (cap) => {
    const w = window as unknown as { __stops?: Set<Element>; __last?: Element | null };
    const stops = (w.__stops ??= new Set());
    const el = document.activeElement;
    // A date or time field is several stops of its own (day, month, year): still the same element.
    const inside = el === w.__last;
    w.__last = el;
    if (!el || el === document.body) return { on: null, again: false, problem: null };
    const on =
      `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent).trim().replace(/\s+/g, " ").slice(0, 50)}"` +
      `${el.id ? ` #${el.id}` : ""} [${el.getAttribute("data-testid") ?? el.getAttribute("class")?.slice(0, 60) ?? ""}]`;
    const again = !inside && stops.has(el);
    stops.add(el);

    const drawn = (node: Element, pseudo?: string): boolean => {
      const s = getComputedStyle(node, pseudo);
      return (
        s.outlineStyle !== "none" &&
        parseFloat(s.outlineWidth) >= 1.5 &&
        !/(?:, 0\)|\/ 0\)|^transparent)$/.test(s.outlineColor)
      );
    };
    const ring = (): boolean => {
      // On the picker button inside a date or time field: the browser draws its own ring there, which a page can't read.
      if (el.matches('input:is([type="date"], [type="time"]):not(:focus)')) return true;
      const near = [el, ...(el.parentElement ? [...el.parentElement.children] : [])];
      if (near.some((n) => drawn(n))) return true;
      if (drawn(el, "::before") || drawn(el, "::after")) return true;
      let up = el.parentElement;
      for (let i = 0; up && i < 6; i++, up = up.parentElement) if (drawn(up)) return true;
      return false;
    };
    // A native input hidden under the control that draws it is measured by its label.
    const boxOf = (): Element => {
      const r = el.getBoundingClientRect();
      const hidden = r.width < 8 || r.height < 8 || getComputedStyle(el).opacity === "0";
      return hidden ? (el.closest("label") ?? el.parentElement ?? el) : el;
    };
    let under = "";
    const seen = (): boolean => {
      const box = boxOf();
      for (const r of box.getClientRects()) {
        const x0 = Math.max(r.left, 0);
        const y0 = Math.max(r.top, 0);
        const x1 = Math.min(r.right, innerWidth);
        const y1 = Math.min(r.bottom, innerHeight);
        if (x1 - x0 < 1 || y1 - y0 < 1) continue;
        for (const fx of [0.5, 0.1, 0.9])
          for (const fy of [0.5, 0.1, 0.9]) {
            const hit = document.elementFromPoint(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
            if (hit && (box.contains(hit) || hit.closest("label")?.contains(el))) return true;
            under = hit
              ? ` (under ${hit.tagName.toLowerCase()}.${(hit.getAttribute("class") ?? "").slice(0, 40)}, y ${String(Math.round(r.top))}–${String(Math.round(r.bottom))} of ${String(innerHeight)}, scrolled ${String(Math.round(scrollY))} of ${String(document.documentElement.scrollHeight - innerHeight)})`
              : "";
          }
      }
      return false;
    };
    const until = performance.now() + cap;
    let problem: string | null;
    do {
      problem = !ring()
        ? "no visible focus"
        : !seen()
          ? `focused but out of sight or covered${under}`
          : null;
      if (problem) await new Promise((r) => requestAnimationFrame(r));
    } while (problem && performance.now() < until);
    return { on, again, problem };
  }, SETTLE_FOCUS_MS);
}

/** The controls inside `root` that Tab should reach and this walk did not. */
async function missed(page: Page, root: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const stops = (window as unknown as { __stops?: Set<Element> }).__stops ?? new Set<Element>();
    const all = [
      ...document.querySelectorAll<HTMLElement>(
        `${selector} :is(a[href], button, input, select, textarea, summary, [tabindex])`,
      ),
    ];
    return all
      .filter((el) => {
        if (el.tabIndex < 0 || stops.has(el) || el.closest("[inert]") || el.matches(":disabled"))
          return false;
        if (!el.checkVisibility({ visibilityProperty: true })) return false;
        // One stop per radio group.
        if (el instanceof HTMLInputElement && el.type === "radio")
          return ![...stops].some(
            (s) => s instanceof HTMLInputElement && s.type === "radio" && s.name === el.name,
          );
        return true;
      })
      .map(
        (el) =>
          `never reached: ${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 50)}" [${el.getAttribute("data-testid") ?? ""}]`,
      );
  }, root);
}

const startWalk = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { __stops?: Set<Element> }).__stops = new Set();
  });

/**
 * Tabs once round the page from its top: the skip link comes first, every control is reached, each shows its focus,
 * and focus leaves the page at the end (no trap). Returns what went wrong.
 */
export async function walk(page: Page): Promise<string[]> {
  const problems: string[] = [];
  await page.evaluate(() => {
    // Where Tab starts from: a plain blur keeps the browser's starting point where focus was, so a mark at the top
    // takes focus and goes.
    const top = document.createElement("span");
    top.tabIndex = -1;
    document.body.prepend(top);
    top.focus();
    top.remove();
    scrollTo({ top: 0, behavior: "instant" });
  });
  await startWalk(page);
  for (let i = 0; i < MAX_STOPS; i++) {
    await page.keyboard.press("Tab");
    const step = await look(page);
    if (i === 0 && !step.on?.includes("Skip to content"))
      problems.push(`the first Tab lands on ${step.on ?? "nothing"}, not the skip link`);
    if (step.on === null || step.again) break;
    if (step.problem) problems.push(`${step.problem}: ${step.on}`);
    if (i === MAX_STOPS - 1) problems.push(`still tabbing after ${String(MAX_STOPS)} stops`);
  }
  problems.push(...(await missed(page, "body")));
  return problems;
}

const OPEN_DIALOG = 'dialog[open][data-state="open"], [role="dialog"][data-state="open"]';

/**
 * Opens what `opener` opens with Enter and checks it: focus goes in, axe finds nothing serious or critical, Tab goes
 * round every control inside and never out (a modal one), each stop shows its focus, Escape closes it, and focus is
 * back on the opener. Returns what went wrong.
 */
export async function checkDialog(page: Page, opener: Locator, name: string): Promise<string[]> {
  const problems: string[] = [];
  const add = (what: string): void => {
    problems.push(`dialog ${name}: ${what}`);
  };
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.locator(OPEN_DIALOG).last();
  const opened = await dialog.waitFor({ timeout: OPEN_MS }).then(
    () => true,
    () => false,
  );
  if (!opened) return [`dialog ${name}: Enter opened nothing`];
  await dialog.evaluate(async (el) => {
    const until = performance.now() + 8_000;
    const busy = (): boolean =>
      el.getAnimations({ subtree: true }).some((a) => {
        const loops = a.effect?.getComputedTiming().iterations === Infinity;
        return !loops && (a.playState === "running" || a.pending);
      });
    while (busy() && performance.now() < until) await new Promise((r) => requestAnimationFrame(r));
  });
  const inside = (): Promise<boolean> =>
    dialog.evaluate((el) => el.contains(document.activeElement));
  if (!(await inside())) add("focus did not move in");

  const axe = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .include("dialog[open], .popover")
    .analyze();
  for (const v of axe.violations)
    if (v.impact === "serious" || v.impact === "critical")
      add(`axe ${v.impact} ${v.id} at ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);

  for (const m of await markupProblems(page)) add(m);
  if ((page.viewportSize()?.width ?? 0) < 500)
    for (const t of await smallTargets(page, "dialog[open]")) add(`target ${t}`);

  if (await dialog.evaluate((el) => el.tagName === "DIALOG")) {
    await startWalk(page);
    for (let i = 0; i < MAX_STOPS; i++) {
      await page.keyboard.press("Tab");
      const step = await look(page);
      if (!(await inside())) {
        add(`Tab left it for ${step.on ?? "the page behind"}`);
        break;
      }
      if (step.again) break;
      if (step.problem) add(`${step.problem}: ${step.on ?? ""}`);
    }
    for (const m of await missed(page, "dialog[open]")) add(m);
  }

  await page.keyboard.press("Escape");
  await expect(page.locator(OPEN_DIALOG), `${name} closes on Escape`).toHaveCount(0);
  const back = await expect(opener)
    .toBeFocused({ timeout: OPEN_MS })
    .then(
      () => true,
      () => false,
    );
  if (!back)
    add(`focus did not go back to its opener but to ${(await look(page)).on ?? "nothing"}`);
  return problems;
}

/** A person at a keyboard: Tab to a control, see where focus is, press a key. A missed control or a trap fails. */
export class Keys {
  constructor(readonly page: Page) {}

  /** From here on the test fails if anything but the keyboard is used (`noPointer`). */
  static async arm(page: Page): Promise<Keys> {
    await page.context().addInitScript(() => {
      for (const type of ["pointerdown", "mousedown", "touchstart"])
        addEventListener(
          type,
          () => {
            console.error(`[keyboard journey] a ${type} was used`);
          },
          { capture: true },
        );
    });
    return new Keys(page);
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }

  /** Tabs (or Shift+Tabs) until `target`, or a control inside it, has focus; every stop on the way shows itself. */
  async to(target: Locator, { back = false, max = 120 } = {}): Promise<void> {
    await expect(target).toBeVisible({ timeout: OPEN_MS });
    const on = (): Promise<boolean> => target.evaluate((el) => el.contains(document.activeElement));
    const trail: string[] = [];
    for (let i = 0; i < max; i++) {
      await this.press(back ? "Shift+Tab" : "Tab");
      const step = await look(this.page);
      trail.push(step.on ?? "(page end)");
      expect(step.problem, step.on ?? "").toBeNull();
      if (await on()) return;
    }
    throw new Error(
      `Tab never reached ${target.toString()}; last stops:\n${trail.slice(-12).join("\n")}`,
    );
  }

  async enter(target: Locator): Promise<void> {
    await this.to(target);
    await this.press("Enter");
  }

  async type(target: Locator, text: string): Promise<void> {
    await this.to(target);
    await this.page.keyboard.type(text);
  }

  /** Tab into a radio group, then arrow keys to the choice. */
  async choose(group: Locator, choice: Locator): Promise<void> {
    await this.to(group);
    const chosen = (): Promise<boolean> =>
      choice.evaluate((el) =>
        el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true",
      );
    for (let i = 0; i < 12; i++) {
      if (await chosen()) return;
      // On the choice already, but a group with nothing chosen yet needs Space to take it.
      const onIt = await choice.evaluate((el) => el === document.activeElement);
      await this.press(onIt ? " " : "ArrowRight");
    }
    expect(await chosen(), `arrow keys reach ${choice.toString()}`).toBe(true);
  }

  /** Focus was not dropped on `<body>` by what just happened on screen. */
  async keptFocus(what: string): Promise<void> {
    await expect
      .poll(async () => (await look(this.page)).on, {
        message: `${what}: focus is still on the page`,
        timeout: OPEN_MS,
      })
      .not.toBeNull();
  }
}
