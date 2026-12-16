/**
 * When the control someone just used goes away, their place on the page stays (WCAG 2.4.3; DESIGN §13). "Request
 * points" turns into "Request sent", an approved request leaves the list, a sent form becomes its answer: the browser
 * then drops focus on `<body>`, and a screen reader starts again from the top. Here focus goes to what is left around
 * the control, so reading and Tab carry on from there. One watcher for the app, not a line in every component; a
 * component that places focus itself (a code, a dialog, a new page's heading) gets there first and is left alone.
 */

/** How long a page that streams in after its loading skeleton may take to show its heading. */
export const FOCUS_HEADING_WAIT_MS = 5_000;

/** Marks the block that took the focus: not a control, so it draws no ring (globals.css). */
export const LANDING = "data-focus-landing";

/** `el`'s ancestors inside `<body>`, nearest first: where focus can land if `el` goes. */
export function around(el: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) out.push(up);
  return out;
}

/** Focuses the nearest of `places` still on the page; false when none is. */
export function land(places: readonly HTMLElement[]): boolean {
  const place = places.find((p) => p.isConnected && p !== document.documentElement);
  if (!place) return false;
  const own = place.hasAttribute("tabindex");
  if (!own) place.tabIndex = -1;
  place.setAttribute(LANDING, "");
  place.focus({ preventScroll: true });
  place.addEventListener(
    "blur",
    () => {
      place.removeAttribute(LANDING);
      // Left focusable, a later click on its text would take focus here.
      if (!own) place.removeAttribute("tabindex");
    },
    { once: true },
  );
  return true;
}

const nowhere = (): boolean =>
  !document.activeElement?.isConnected || document.activeElement === document.body;

/**
 * Moves focus to the page's `h1` (focusable from script only) when focus was lost with the old page. A page that
 * streams in after its loading skeleton (which has no `h1`) gets it when the heading arrives, if focus is still
 * lost then; content left inert by a Wallet card's wipe gets it when the wipe lifts inert. Returns the function
 * that stops waiting (the next navigation).
 *
 * The focused heading says the page's name, so Next.js's own announcement of the new title stays quiet for this
 * navigation, or a screen reader would hear the name twice (P5-09). Focus that stayed on the dock or the rail moves
 * nowhere, and there the title is announced as before.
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
  const moving = nowhere();
  // Its node is created after the first load, in an open shadow root (next/dist/client/components/app-router-announcer).
  document
    .querySelector("next-route-announcer")
    ?.shadowRoot?.querySelector("[aria-live]")
    ?.setAttribute("aria-live", moving ? "off" : "assertive");
  if (!moving || tryFocus()) return () => undefined;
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

/** Starts watching; returns the function that stops. */
export function keepFocus(): () => void {
  let used: { el: Element; places: HTMLElement[]; path: string } | null = null;
  const onFocus = (e: FocusEvent): void => {
    const el = e.target;
    used = el instanceof Element ? { el, places: around(el), path: location.pathname } : null;
  };
  // Left on purpose (a click on nothing): the control is still there, and nothing has to be kept.
  const onBlur = (): void => {
    const was = used;
    queueMicrotask(() => {
      if (was && used === was && was.el.isConnected && !was.el.matches(":disabled")) used = null;
    });
  };
  const gone = new MutationObserver(() => {
    if (!used || used.el.isConnected) return;
    const { places, path } = used;
    used = null;
    if (!nowhere()) return;
    if (path === location.pathname) land(places);
    // Another page. A shell's own pages do this themselves (`RouteContent`, which the old page's removal follows); this
    // is for a page without one (help, sign-in) and for a shell that has only just arrived (joining a shop, P5-09).
    else focusNewPage(document.body);
  });
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", onBlur);
  gone.observe(document.body, { childList: true, subtree: true });
  return () => {
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("focusout", onBlur);
    gone.disconnect();
  };
}
