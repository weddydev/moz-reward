/**
 * Which control is in use and what is around it, so that focus has somewhere to go when the control goes away (WCAG
 * 2.4.3). `keepFocus` (`a11y-watch.ts`) acts on it, in a chunk that arrives after the page works. On a slow connection
 * or a busy phone the control can be gone by then, and a removed element no longer says where it was: so this small
 * part is in the page's own code and remembers from hydration on (P5-14, KI-289).
 */

/** Nothing on the page has the focus. */
export const nowhere = (): boolean =>
  !document.activeElement?.isConnected || document.activeElement === document.body;

/**
 * A control, its ancestors inside `<body>` (nearest first: where focus can land if it goes), the dialog it is in
 * (asked now: once removed it is in none), and its page.
 */
export type Place = { el: Element; places: HTMLElement[]; dialog: Element | null; path: string };

export function placeOf(el: Element): Place {
  const places: HTMLElement[] = [];
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement)
    places.push(up);
  return { el, places, dialog: el.closest("dialog"), path: location.pathname };
}

export type FocusTrack = { used: Place | null; stop: () => void };

/** Follows the control in use. `onEnter` hears each one that takes the focus, and the one before it, first. */
export function trackFocus(onEnter?: (el: Element, from: Place | null) => void): FocusTrack {
  const onFocus = (e: FocusEvent): void => {
    const el = e.target;
    if (el instanceof Element) onEnter?.(el, track.used);
    track.used = el instanceof Element ? placeOf(el) : null;
  };
  // Left on purpose (a click on nothing): the control is still there, and nothing has to be kept. Not when only the
  // window lost focus (another tab or app): the control stays the active element, and may go while they are away.
  const onBlur = (): void => {
    const was = track.used;
    queueMicrotask(() => {
      if (!was || track.used !== was || document.activeElement === was.el) return;
      if (was.el.isConnected && !was.el.matches(":disabled")) track.used = null;
    });
  };
  const track: FocusTrack = {
    // Something may be in use already: this starts after the page is drawn.
    used: !nowhere() && document.activeElement ? placeOf(document.activeElement) : null,
    stop: () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    },
  };
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", onBlur);
  return track;
}

let early: FocusTrack | null = null;

const PRESSES = ["pointerdown", "keydown"] as const;
/** On their own these move nobody on: Ctrl only silences some screen readers, the others start a shortcut. */
const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta"]);

/**
 * A new press once the control has gone: the person has moved on, and a watcher that arrives after it must not pull
 * them back. The press that took the control away came while it was still there; a key held down is that same press.
 */
function onPress(e: Event): void {
  if (!early?.used || early.used.el.isConnected) return;
  if (!(e instanceof KeyboardEvent && (e.repeat || MODIFIERS.has(e.key)))) early.used = null;
}

/** Remembers the control in use until `keepFocus` takes over. Called once the page works. */
export function rememberFocus(): void {
  if (early) return;
  early = trackFocus();
  for (const type of PRESSES)
    document.addEventListener(type, onPress, { capture: true, passive: true });
}

/** What was in use when `keepFocus` starts; it follows the focus itself from here on. */
export function takeRemembered(): Place | null {
  const used = early?.used ?? null;
  early?.stop();
  early = null;
  for (const type of PRESSES) document.removeEventListener(type, onPress, true);
  return used;
}
