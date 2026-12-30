import { nowhere } from "./focus-place";

/** How long a page that streams in after its loading skeleton may take to show its heading. */
export const FOCUS_HEADING_WAIT_MS = 5_000;

/** The person's own input: from here on the page doesn't move them. Not `scroll`: Next.js and the browser scroll too. */
const TAKES_OVER = ["pointerdown", "keydown", "wheel", "touchmove"] as const;

/**
 * Moves focus to the page's `h1` (focusable from script only) when focus was lost with the old page. A page that
 * streams in after its loading skeleton (which has no `h1`) gets it when the heading arrives, if focus is still
 * lost then; content left inert by a Wallet card's wipe gets it when the wipe lifts inert. Returns the function
 * that stops waiting (the next navigation).
 * The heading then says the page's name: `quietAnnouncer` (lib/a11y-watch) keeps Next.js from saying it again.
 *
 * `card` (back on the Wallet, `opened-card.ts`): the path of the shop whose card was opened. Focus goes on from the
 * heading to that card, scrolled into view if it is off screen, unless the person has done anything on the page since.
 */
export function focusNewPage(content: HTMLElement, card: string | null = null): () => void {
  let heading: HTMLElement | null = null;
  const tryHeading = (): boolean => {
    const found = content.querySelector<HTMLElement>("h1");
    if (!found) return false;
    // A Wallet card's wipe keeps the content inert until `openWipe` lifts it, which runs after this: focus() on an
    // inert element is ignored, so wait for the lift (CI 45952507494, WebKit).
    if (found.closest("[inert]")) return false;
    if (nowhere()) {
      if (!found.hasAttribute("tabindex")) found.setAttribute("tabindex", "-1");
      found.focus({ preventScroll: true });
    }
    heading = found;
    return true;
  };
  /** True once there is nothing left to do. */
  const tryFocus = (): boolean => {
    if (!heading && !tryHeading()) return false;
    if (card === null) return true;
    if (!nowhere() && document.activeElement !== heading) return true;
    const link = [...content.querySelectorAll<HTMLElement>("a.m-wcard")].find(
      (a) => a.getAttribute("href") === card,
    );
    if (!link || link.closest("[inert]")) return false;
    link.focus({ preventScroll: true });
    const box = link.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight)
      link.scrollIntoView({ block: "center", behavior: "instant" });
    return true;
  };
  if (!nowhere() || tryFocus()) return () => undefined;
  const watch = new MutationObserver(() => {
    if (tryFocus()) stop();
  });
  const timer = window.setTimeout(stop, FOCUS_HEADING_WAIT_MS);
  // Only the way to the card: a heading that is still to come gets lost focus as on any page.
  const takeOver = (): void => {
    card = null;
    if (heading) stop();
  };
  const options = { capture: true, passive: true };
  if (card !== null)
    for (const type of TAKES_OVER) window.addEventListener(type, takeOver, options);
  function stop(): void {
    watch.disconnect();
    window.clearTimeout(timer);
    for (const type of TAKES_OVER) window.removeEventListener(type, takeOver, options);
  }
  watch.observe(content, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["inert"],
  });
  return stop;
}
