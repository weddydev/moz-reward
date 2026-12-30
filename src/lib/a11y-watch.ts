/**
 * The app's accessibility watchers (P5-09), one chunk fetched right after hydration (`after-hydration.ts`) so no page's
 * first load carries them: focus kept when a control goes away, statuses said once, the first invalid field focused,
 * and links inside an open sheet.
 */
import { currentTrigger, FOCUS_LOST } from "@/components/ui/overlay-trigger";
import { leaveSheets, sheetHistory } from "@/components/ui/sheet-history";
import { watchStatuses } from "./announce";
import { watchForms } from "./focus-invalid";
import { focusNewPage } from "./focus-page";
import { nowhere, type Place, placeOf, takeRemembered, trackFocus } from "./focus-place";
import { onPageChange } from "./page-changes";

/** Marks the block that took the focus: not a control, so it draws no ring (globals.css). */
export const LANDING = "data-focus-landing";

/** Focuses the nearest of `places` still on the page; false when none is. */
function land(places: readonly HTMLElement[]): boolean {
  const place = places.find((p) => p.isConnected && p !== document.documentElement);
  if (!place) return false;
  const own = place.hasAttribute("tabindex");
  if (!own) place.tabIndex = -1;
  place.setAttribute(LANDING, "");
  place.focus({ preventScroll: true });
  const leave = (): void => {
    // Another window or tab came to the front: the place is still in use. Without its tabindex the browser would
    // drop the focus on `<body>`, and it would be gone when the person comes back (P5-14).
    if (document.activeElement === place) return;
    place.removeEventListener("blur", leave);
    place.removeAttribute(LANDING);
    // Left focusable, a later click on its text would take focus here.
    if (!own) place.removeAttribute("tabindex");
  };
  place.addEventListener("blur", leave);
  return true;
}

/**
 * When the control someone just used goes away, their place on the page stays (WCAG 2.4.3; DESIGN §13). "Request
 * points" turns into "Request sent", an approved request leaves the list, a sent form becomes its answer: the browser
 * then drops focus on `<body>`, and a screen reader starts again from the top. Here focus goes to what is left around
 * the control, so reading and Tab carry on from there. One watcher for the app, not a line in every component; a
 * component that places focus itself (a code, a new page's heading) does it in the commit, before this, and is left
 * alone. `Overlay` gives focus back to its trigger; when that is gone it asks here (`FOCUS_LOST`). A control that went
 * before this chunk arrived was remembered (`focus-place.ts`), and gets its place kept now (P5-14, KI-289).
 */
export function keepFocus(): () => void {
  /** Per open dialog, what was in use when it opened. */
  const openers = new WeakMap<Element, Place>();
  const before = takeRemembered();
  const focus = trackFocus((el, used) => {
    const dialog = el.closest("dialog");
    const from = used?.dialog;
    // Into a dialog from outside it, and not back from one that was opened inside it.
    if (dialog && from !== dialog && !(from && dialog.contains(openers.get(from)?.el ?? null))) {
      const trigger = currentTrigger();
      const opener = used ?? (trigger && !dialog.contains(trigger) ? placeOf(trigger) : null);
      // Nothing in use: focus only came back from the browser's own controls (a date picker). The opener stands.
      if (opener) openers.set(dialog, opener);
    }
  });
  const back = (to: Place | undefined | null): void => {
    // Another page. A shell's own pages do this themselves (`RouteContent`, which the old page's removal follows); this
    // is for a page without one (help, sign-in), for a shell that has only just arrived (joining a shop, P5-09), and
    // for an overlay nothing on this page opened (`?rate=1`).
    if (to?.path !== location.pathname) focusNewPage(document.body);
    else if (to.el.isConnected && to.el instanceof HTMLElement)
      to.el.focus({ preventScroll: true });
    else if (!land(to.places)) focusNewPage(document.body);
  };
  /** `was` was in use and is off the page. */
  const gone = (was: Place): void => {
    if (!nowhere()) return;
    const { dialog } = was;
    // Another page, or a whole overlay its parent took away: what opened it.
    if (was.path !== location.pathname) back(was);
    else if (dialog && !dialog.isConnected) back(openers.get(dialog));
    else land(was.places);
  };
  const unwatch = onPageChange(() => {
    const was = focus.used;
    if (!was || was.el.isConnected) return;
    focus.used = null;
    gone(was);
  });
  if (before && !before.el.isConnected) gone(before);
  // Still there but disabled while it sends: the browser has dropped its focus already.
  else focus.used ??= before;
  const onLost = (e: Event): void => {
    const dialog = (e as CustomEvent<Element | null>).detail;
    // Still inside the dialog that is leaving.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    back(dialog && openers.get(dialog));
  };
  document.addEventListener(FOCUS_LOST, onLost);
  return () => {
    focus.stop();
    document.removeEventListener(FOCUS_LOST, onLost);
    unwatch();
  };
}

/**
 * A new page whose heading takes the focus says its own name, so Next.js's announcement of the new title stays quiet
 * for that navigation, or a screen reader would hear the name twice. Focus that stayed on the dock or the rail moves
 * nowhere, and there the title is announced as before. Runs once the new page is in, before Next.js's effect.
 */
export function quietAnnouncer(): () => void {
  let path = location.pathname;
  return onPageChange(() => {
    if (path === location.pathname) return;
    path = location.pathname;
    const moving = nowhere() || document.activeElement?.matches("h1[tabindex='-1']");
    // Created after the first load, in an open shadow root (next/dist/client/components/app-router-announcer).
    document
      .querySelector("next-route-announcer")
      ?.shadowRoot?.querySelector("[aria-live]")
      ?.setAttribute("aria-live", moving ? "off" : "assertive");
  });
}

/** Once an overlay's body or a long menu (`.scroll-cue`) is scrolled, `data-scrolled` fades its top edge. */
export function watchScrolled(): () => void {
  const onScroll = (e: Event): void => {
    if (e.target instanceof Element && e.target.matches(".overlay-body, .scroll-cue"))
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
