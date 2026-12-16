/** How long a page that streams in after its loading skeleton may take to show its heading. */
export const FOCUS_HEADING_WAIT_MS = 5_000;

/** Nothing on the page has the focus. */
export const nowhere = (): boolean =>
  !document.activeElement?.isConnected || document.activeElement === document.body;

/**
 * Moves focus to the page's `h1` (focusable from script only) when focus was lost with the old page. A page that
 * streams in after its loading skeleton (which has no `h1`) gets it when the heading arrives, if focus is still
 * lost then; content left inert by a Wallet card's wipe gets it when the wipe lifts inert. Returns the function
 * that stops waiting (the next navigation).
 * The heading then says the page's name: `quietAnnouncer` (lib/a11y-watch) keeps Next.js from saying it again.
 */
export function focusNewPage(content: HTMLElement): () => void {
  const tryFocus = (): boolean => {
    const heading = content.querySelector<HTMLElement>("h1");
    if (!heading) return false;
    // A Wallet card's wipe keeps the content inert until `openWipe` lifts it, which runs after this: focus() on an
    // inert element is ignored, so wait for the lift (CI 45952507494, WebKit).
    if (heading.closest("[inert]")) return false;
    if (nowhere()) {
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
    return true;
  };
  if (!nowhere() || tryFocus()) return () => undefined;
  const watch = new MutationObserver(() => {
    if (tryFocus()) stop();
  });
  const timer = window.setTimeout(stop, FOCUS_HEADING_WAIT_MS);
  function stop(): void {
    watch.disconnect();
    window.clearTimeout(timer);
  }
  watch.observe(content, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["inert"],
  });
  return stop;
}
