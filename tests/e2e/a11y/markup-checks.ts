import type { Page } from "@playwright/test";

/**
 * P5-09 step C: touch targets, live regions and form errors (plan docs/plans/p5-09.md §8). Used by the axe sweep on
 * every page and dialog, and by the specs that press things.
 */

/** DESIGN §13. Half a pixel of rounding allowed. */
const TARGET = 44;

/**
 * Every control inside `root` answers a tap within a 44×44 px box round its centre (its own size, or a hit area that
 * reaches past it), with nothing else taking the tap there. A link inside a sentence is the WCAG 2.5.8 exception.
 * Returns the ones that don't.
 */
export async function smallTargets(page: Page, root = "body"): Promise<string[]> {
  return page.evaluate(
    ({ selector, size }) => {
      const half = size / 2 - 0.5;
      const controls = document.querySelectorAll<HTMLElement>(
        `${selector} :is(a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="slider"])`,
      );
      const out: string[] = [];
      const pageY = scrollY;
      const seen = new Set<Element>();
      for (const el of controls) {
        if (el.closest("[inert], [aria-hidden='true'], .m-toasts") || el.matches(":disabled"))
          continue;
        if (!el.checkVisibility({ visibilityProperty: true })) continue;
        // The skip link is on screen only with keyboard focus; a file input is pressed through its button.
        if (el.matches('[href^="#"].sr-only, input[type="file"], .m-toast-x')) continue;
        const label = el.matches("input") ? el.closest("label") : null;
        const box = label ?? el;
        if (seen.has(box)) continue;
        seen.add(box);
        const inSentence =
          el.matches("a, button") &&
          getComputedStyle(el).display === "inline" &&
          [...(el.parentElement?.childNodes ?? [])].some(
            (n) => n.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(n.textContent ?? ""),
          );
        if (inSentence) continue;
        box.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const r = box.getBoundingClientRect();
        if (r.width >= size - 0.5 && r.height >= size - 0.5) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const takes = (x: number, y: number): boolean => {
          // Past the edge of the screen there is nothing to tap: the target ends there for every design.
          const hit = document.elementFromPoint(
            Math.min(Math.max(x, 0), innerWidth - 1),
            Math.min(Math.max(y, 0), innerHeight - 1),
          );
          if (!hit) return false;
          if (box.contains(hit)) return true;
          return hit.closest("label")?.control === el;
        };
        const wide = r.width >= size - 0.5 || (takes(cx - half, cy) && takes(cx + half, cy));
        const tall = r.height >= size - 0.5 || (takes(cx, cy - half) && takes(cx, cy + half));
        if (wide && tall) continue;
        const name = (el.getAttribute("aria-label") ?? box.textContent).trim().replace(/\s+/g, " ");
        out.push(
          `${String(Math.round(r.width))}×${String(Math.round(r.height))}${wide ? "" : " narrow"}${tall ? "" : " short"}: ${el.tagName.toLowerCase()} "${name.slice(0, 40)}" [${el.getAttribute("data-testid") ?? el.getAttribute("class")?.slice(0, 90) ?? ""}]`,
        );
      }
      scrollTo({ top: pageY, behavior: "instant" });
      return out;
    },
    { selector: root, size: TARGET },
  );
}

/**
 * The live regions and the fields' messages as they stand: no live region inside another (both would speak), and
 * every field marked invalid is described by a message that is there and says something.
 */
export async function markupProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const what = (el: Element): string =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 40)}" [${el.getAttribute("data-testid") ?? ""}]`;
    const live =
      '[aria-live]:not([aria-live="off"]), [role="status"]:not([aria-live="off"]), [role="alert"]:not([aria-live="off"])';
    const nested = [...document.querySelectorAll(live)]
      .filter((el) => el.parentElement?.closest(live))
      .map((el) => `a live region inside another: ${what(el)}`);
    const silent = [...document.querySelectorAll('[aria-invalid="true"]')]
      .filter((el) => {
        const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
        return !ids.some((id) => (document.getElementById(id)?.textContent ?? "").trim() !== "");
      })
      .map((el) => `marked invalid with no message linked: ${what(el)}`);
    return [...nested, ...silent];
  });
}

/** What a screen reader would be told on this page, in order, from the moment it is called. */
export type Heard = { text: string; how: "polite" | "assertive"; at: number };

/**
 * Listens as a screen reader does: a live region speaks when its text changes, an alert also when it arrives, and
 * nothing behind an open dialog speaks. Call before the first `goto`; every page then keeps its own list.
 */
export async function listen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __heard: Heard[] };
    w.__heard = [];
    const LIVE = '[role="status"], [role="alert"], [aria-live]';
    const spoken = new WeakMap<Element, string>();
    const textOf = (el: Element): string => el.textContent.replace(/\s+/g, " ").trim();
    const region = (node: Node | null): Element | null => {
      const el = node instanceof Element ? node : (node?.parentElement ?? null);
      let top = el?.closest(LIVE) ?? null;
      for (let up = top; up; up = up.parentElement?.closest(LIVE) ?? null) top = up;
      return top;
    };
    const speak = (el: Element, arrived: boolean): void => {
      const how =
        el.getAttribute("aria-live") ??
        (el.getAttribute("role") === "alert" ? "assertive" : "polite");
      const text = textOf(el);
      const before = spoken.get(el) ?? "";
      spoken.set(el, text);
      if (how === "off" || text === "" || text === before) return;
      if (arrived && how !== "assertive") return;
      const root = el.getRootNode();
      const place = root instanceof ShadowRoot ? root.host : el;
      const top = [...document.querySelectorAll("dialog[open]")].at(-1);
      if (!place.isConnected || (top && !top.contains(place)) || place.closest("[inert]")) return;
      w.__heard.push({ text, how: how as Heard["how"], at: Math.round(performance.now()) });
    };
    const hear = (records: MutationRecord[]): void => {
      const changed = new Set<Element>();
      const arrived = new Set<Element>();
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (!(n instanceof Element)) continue;
          for (const el of [...(n.matches(LIVE) ? [n] : []), ...n.querySelectorAll(LIVE)])
            if (region(el) === el && !spoken.has(el)) arrived.add(el);
        }
        const at = region(r.target);
        if (at && !arrived.has(at)) changed.add(at);
      }
      for (const el of arrived) speak(el, true);
      for (const el of changed) speak(el, false);
    };
    const opts = { childList: true, subtree: true, characterData: true };
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init);
      new MutationObserver(hear).observe(root, opts);
      return root;
    };
    new MutationObserver(hear).observe(document, opts);
  });
}

export const heard = (page: Page): Promise<Heard[]> =>
  page.evaluate(() => (window as unknown as { __heard?: Heard[] }).__heard ?? []);

/** The same words twice within this long is one event announced twice. */
const TWICE_MS = 4_000;

/** Things said twice for one event: the same text again, or a shorter text the longer one already held. */
export function saidTwice(list: readonly Heard[]): string[] {
  const plain = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  return list.flatMap((h, i) =>
    list.slice(i + 1).flatMap((later) => {
      if (later.at - h.at > TWICE_MS) return [];
      const [a, b] = [plain(h.text), plain(later.text)];
      return a !== "" && (a.includes(b) || b.includes(a))
        ? [`"${h.text}" and "${later.text}"`]
        : [];
    }),
  );
}
