/**
 * The app's accessibility watchers (P5-09), one chunk fetched right after hydration (`after-hydration.ts`) so no page's
 * first load carries them: focus kept when a control goes away, statuses said once, the first invalid field focused,
 * and links inside an open sheet.
 */
import { currentTrigger, FOCUS_LOST } from "@/components/ui/overlay-trigger";
import { leaveSheets, sheetHistory } from "@/components/ui/sheet-history";
import { watchStatuses } from "./announce";
import { watchForms } from "./focus-invalid";
import { focusNewPage, nowhere } from "./focus-page";

/** Marks the block that took the focus: not a control, so it draws no ring (globals.css). */
export const LANDING = "data-focus-landing";

/** `el`'s ancestors inside `<body>`, nearest first: where focus can land if `el` goes. */
function around(el: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) out.push(up);
  return out;
}

/** Focuses the nearest of `places` still on the page; false when none is. */
function land(places: readonly HTMLElement[]): boolean {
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

/** A control, what is around it, the dialog it is in (asked now: once removed it is in none), and its page. */
type Place = { el: Element; places: HTMLElement[]; dialog: Element | null; path: string };

const placeOf = (el: Element): Place => ({
  el,
  places: around(el),
  dialog: el.closest("dialog"),
  path: location.pathname,
});

/**
 * When the control someone just used goes away, their place on the page stays (WCAG 2.4.3; DESIGN §13). "Request
 * points" turns into "Request sent", an approved request leaves the list, a sent form becomes its answer: the browser
 * then drops focus on `<body>`, and a screen reader starts again from the top. Here focus goes to what is left around
 * the control, so reading and Tab carry on from there. One watcher for the app, not a line in every component; a
 * component that places focus itself (a code, a new page's heading) does it in the commit, before this, and is left
 * alone. `Overlay` gives focus back to its trigger; when that is gone it asks here (`FOCUS_LOST`).
 */
export function keepFocus(): () => void {
  let used: Place | null = null;
  /** Per open dialog, what was in use when it opened. */
  const openers = new WeakMap<Element, Place>();
  const onFocus = (e: FocusEvent): void => {
    const el = e.target;
    const dialog = el instanceof Element ? el.closest("dialog") : null;
    const from = used?.dialog;
    // Into a dialog from outside it, and not back from one that was opened inside it.
    if (dialog && from !== dialog && !(from && dialog.contains(openers.get(from)?.el ?? null))) {
      const trigger = currentTrigger();
      const opener = used ?? (trigger && !dialog.contains(trigger) ? placeOf(trigger) : null);
      // Nothing in use: focus only came back from the browser's own controls (a date picker). The opener stands.
      if (opener) openers.set(dialog, opener);
    }
    used = el instanceof Element ? placeOf(el) : null;
  };
  // Something may be in use already: this module arrives after the page works.
  if (!nowhere() && document.activeElement) used = placeOf(document.activeElement);
  // Left on purpose (a click on nothing): the control is still there, and nothing has to be kept.
  const onBlur = (): void => {
    const was = used;
    queueMicrotask(() => {
      if (was && used === was && was.el.isConnected && !was.el.matches(":disabled")) used = null;
    });
  };
  const back = (to: Place | undefined | null): void => {
    // Another page. A shell's own pages do this themselves (`RouteContent`, which the old page's removal follows); this
    // is for a page without one (help, sign-in), for a shell that has only just arrived (joining a shop, P5-09), and
    // for an overlay nothing on this page opened (`?rate=1`).
    if (to?.path !== location.pathname) focusNewPage(document.body);
    else if (to.el.isConnected && to.el instanceof HTMLElement)
      to.el.focus({ preventScroll: true });
    else if (!land(to.places)) focusNewPage(document.body);
  };
  const gone = new MutationObserver(() => {
    if (!used || used.el.isConnected) return;
    const was = used;
    used = null;
    if (!nowhere()) return;
    const { dialog } = was;
    // Another page, or a whole overlay its parent took away: what opened it.
    if (was.path !== location.pathname) back(was);
    else if (dialog && !dialog.isConnected) back(openers.get(dialog));
    else land(was.places);
  });
  const onLost = (e: Event): void => {
    const dialog = (e as CustomEvent<Element | null>).detail;
    // Still inside the dialog that is leaving.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    back(dialog && openers.get(dialog));
  };
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", onBlur);
  document.addEventListener(FOCUS_LOST, onLost);
  gone.observe(document.body, { childList: true, subtree: true });
  return () => {
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("focusout", onBlur);
    document.removeEventListener(FOCUS_LOST, onLost);
    gone.disconnect();
  };
}

/**
 * A new page whose heading takes the focus says its own name, so Next.js's announcement of the new title stays quiet
 * for that navigation, or a screen reader would hear the name twice. Focus that stayed on the dock or the rail moves
 * nowhere, and there the title is announced as before. Runs once the new page is in, before Next.js's effect.
 */
export function quietAnnouncer(): () => void {
  let path = location.pathname;
  const watch = new MutationObserver(() => {
    if (path === location.pathname) return;
    path = location.pathname;
    const moving = nowhere() || document.activeElement?.matches("h1[tabindex='-1']");
    // Created after the first load, in an open shadow root (next/dist/client/components/app-router-announcer).
    document
      .querySelector("next-route-announcer")
      ?.shadowRoot?.querySelector("[aria-live]")
      ?.setAttribute("aria-live", moving ? "off" : "assertive");
  });
  watch.observe(document.body, { childList: true, subtree: true });
  return () => {
    watch.disconnect();
  };
}

/** Once an overlay's body is scrolled, `data-scrolled` fades its top edge under the pinned heading. */
export function watchScrolled(): () => void {
  const onScroll = (e: Event): void => {
    if (e.target instanceof Element && e.target.matches(".overlay-body"))
      e.target.toggleAttribute("data-scrolled", e.target.scrollTop > 1);
  };
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    document.removeEventListener("scroll", onScroll, true);
  };
}

/** A plain click on a link that takes this tab to another page of the app (not a new tab, a download or `tel:`). */
function samePageTab(e: MouseEvent, link: HTMLAnchorElement): boolean {
  return (
    e.button === 0 &&
    !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
    (link.target === "" || link.target === "_self") &&
    !link.hasAttribute("download") &&
    link.origin === location.origin
  );
}

/**
 * A link followed from inside an open sheet that has a history entry (`Overlay historyBack`): the entry comes off
 * first, then the same click goes on, so Back from the new page lands on this one and not on an entry for a sheet that
 * is gone. Taps while it comes off are dropped.
 */
export function watchSheetLinks(): () => void {
  let leaving = false;
  const onClick = (e: MouseEvent): void => {
    if (!leaving && sheetHistory().size === 0) return;
    const link = (e.target as Element).closest<HTMLAnchorElement>("dialog[open] a[href]");
    if (!link || !samePageTab(e, link)) return;
    e.preventDefault();
    e.stopPropagation();
    if (leaving) return;
    leaving = true;
    void leaveSheets().then(() => {
      leaving = false;
      link.click();
    });
  };
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("click", onClick, true);
  };
}

/** Starts them all; returns the function that stops them. */
export function watchA11y(): () => void {
  const stops = [
    keepFocus(),
    watchStatuses(),
    watchForms(),
    watchSheetLinks(),
    quietAnnouncer(),
    watchScrolled(),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
