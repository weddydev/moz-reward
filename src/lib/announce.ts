/**
 * What a screen reader is told, once (DESIGN §13; WCAG 4.1.3). Screen readers speak a live region whose text
 * changes: one that arrives on the page with its text already in it ("Photo added.", "Link copied.", a loading
 * skeleton) is mostly skipped, and one behind an open dialog is always skipped, since the page there is inert.
 * `say` speaks through a region made empty first, inside the dialog on top if there is one. `watchStatuses` does that
 * for every status that arrives already filled, so a component just renders its `role="status"`.
 */

/** A region has to be on the page this long, empty, before its text counts as a change. */
const READY_MS = 120;
/** Long enough to be read out; then it goes, so nobody meets the text again further down the page. */
export const SAID_MS = 1_000;
/** A dialog that is closing takes its regions with it: wait for it, up to this long. */
const CLOSING_MS = 2_000;

const HIDDEN =
  "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
const FILLED = '[role="status"], [aria-live="polite"]';
const LIVE = `${FILLED}, [role="alert"], [aria-live="assertive"]`;

/** Says `text` once, politely. Nothing is drawn, and no query finds it: the region sits in a closed shadow root. */
export function say(text: string): void {
  const since = performance.now();
  const start = (): void => {
    const top = [...document.querySelectorAll<HTMLElement>("dialog[open]")].at(-1);
    if (top && top.dataset["state"] === "closing" && performance.now() - since < CLOSING_MS) {
      setTimeout(start, READY_MS);
      return;
    }
    const host = document.createElement("moz-say");
    host.style.cssText = HIDDEN;
    const region = document.createElement("div");
    region.setAttribute("aria-live", "polite");
    host.attachShadow({ mode: "closed" }).append(region);
    (top ?? document.body).append(host);
    setTimeout(() => {
      // That dialog closed in the meantime: say it on what is underneath.
      if (!host.isConnected || top?.dataset["state"] === "closing") {
        host.remove();
        start();
        return;
      }
      region.textContent = text;
      setTimeout(() => {
        host.remove();
      }, SAID_MS);
    }, READY_MS);
  };
  start();
}

const textOf = (el: Element): string => el.textContent.replace(/\s+/g, " ").trim();

/** The statuses in what was just added, outermost first. A whole new page or dialog is read from its heading. */
function arrivals(node: Node): HTMLElement[] {
  if (!(node instanceof HTMLElement) || node.matches("dialog") || node.querySelector("h1, dialog"))
    return [];
  const found = node.matches(FILLED) ? [node] : [...node.querySelectorAll<HTMLElement>(FILLED)];
  return found.filter((el) => textOf(el) !== "" && !el.parentElement?.closest(LIVE));
}

/** Says every status that arrives with its text in it; returns the function that stops. */
export function watchStatuses(): () => void {
  const watch = new MutationObserver((records) => {
    const added = records.flatMap((r) => [...r.addedNodes]);
    // A toast has regions of its own (`Toaster`), but behind an open dialog they are inert: said inside the dialog.
    if (document.querySelector("dialog[open]"))
      for (const node of added)
        if (node instanceof HTMLElement && node.matches(".m-toast"))
          say(textOf(node.querySelector('[data-part="message"]') ?? node));
    for (const el of new Set(added.flatMap(arrivals))) {
      if (!el.isConnected) continue;
      // Some screen readers do speak a new region: off until it has been said here, so it is never heard twice.
      const own = el.getAttribute("aria-live");
      el.setAttribute("aria-live", "off");
      setTimeout(() => {
        // Gone already (a page that loaded at once): nothing left to say.
        if (el.isConnected) say(textOf(el));
        if (own === null) el.removeAttribute("aria-live");
        else el.setAttribute("aria-live", own);
      }, READY_MS);
    }
  });
  watch.observe(document.body, { childList: true, subtree: true });
  // A component with something to say and nothing on the page that shows it: a `say` event on `document`.
  const onSay = (e: Event): void => {
    say((e as CustomEvent<string>).detail);
  };
  document.addEventListener("say", onSay);
  return () => {
    document.removeEventListener("say", onSay);
    watch.disconnect();
  };
}
