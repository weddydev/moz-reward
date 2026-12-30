/**
 * Tab and Shift+Tab cycle inside an open overlay (P0-09 AC 3). The modal <dialog> already makes the page behind
 * inert; this keeps focus from leaving the dialog for the browser's own UI, so the cycle is the same everywhere.
 */
const CANDIDATES = [
  "a[href]",
  "area[href]",
  "button",
  "input:not([type='hidden'])",
  "select",
  "textarea",
  "summary",
  "iframe",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[tabindex]",
].join(",");

function isTabbable(el: HTMLElement): boolean {
  if (el.tabIndex < 0) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.closest("[inert],[hidden],fieldset:disabled")) return false;
  // A radio group is one stop: only its checked radio (or the first, when none is checked) takes Tab.
  if (el instanceof HTMLInputElement && el.type === "radio" && el.name && !el.checked) {
    const group = el.form?.elements.namedItem(el.name);
    const radios =
      group instanceof RadioNodeList
        ? [...group]
        : [...document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)];
    const checked = radios.some((r) => r instanceof HTMLInputElement && r.checked);
    if (checked || radios[0] !== el) return false;
  }
  // checkVisibility is missing in older Safari and in jsdom: treat as visible there.
  return typeof el.checkVisibility === "function"
    ? el.checkVisibility({ visibilityProperty: true })
    : true;
}

export function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CANDIDATES)].filter(isTabbable);
}

/** Call on a Tab keydown inside `root`; wraps focus at either end (or holds it on `root` when nothing is tabbable). */
export function trapTab(event: KeyboardEvent, root: HTMLElement): void {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
  const items = tabbables(root);
  const first = items[0];
  const last = items.at(-1);
  const active = document.activeElement;
  if (!first || !last) {
    event.preventDefault();
    root.focus({ preventScroll: true });
    return;
  }
  const inside = active instanceof HTMLElement && active !== root && root.contains(active);
  // Focus on something that isn't a Tab stop (a status line given focus after its button disabled itself, P3-A):
  // past the last stop, or before the first, the browser would leave the dialog, so wrap like from the end itself.
  const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & 4) !== 0;
  const atEnd = inside && !items.includes(active) && !items.some((el) => follows(active, el));
  const atStart = inside && !items.includes(active) && !items.some((el) => follows(el, active));
  if (event.shiftKey) {
    if (!inside || active === first || atStart) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last || atEnd) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Where a Tab keydown goes when `panel` is a non-modal popover that sits at the end of <body>, away from its
 * `trigger` (P0-12 follow-up): in reading order it belongs right after the trigger. Null: the browser's own move is
 * the right one. The trigger, on a Tab forward: nothing follows it, and the popover has to close (left open, the
 * next Tab would lead back into it).
 */
export function popoverTabTarget(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
  panel: HTMLElement,
  trigger: HTMLElement,
): HTMLElement | null {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return null;
  const active = document.activeElement;
  const items = tabbables(panel);
  if (active === trigger) return event.shiftKey ? null : (items[0] ?? null);
  if (event.shiftKey) return active === panel || active === items[0] ? trigger : null;
  const last = items.at(-1);
  if (last && active !== last) return null;
  const next = tabbables(document.body).find(
    (el) => !panel.contains(el) && (trigger.compareDocumentPosition(el) & 4) !== 0,
  );
  return next ?? trigger;
}
