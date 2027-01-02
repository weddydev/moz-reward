// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LANDING } from "./a11y-watch";
import { HEAD_SCRIPT } from "./head-script";

const TOKEN = "Ab1_-".repeat(8) + "xyz";
const PASSWORD_LINK = `#${TOKEN}`;
const ID_LINK = `#0b6f3c1e-8f5a-4d2b-9c7e-1a2b3c4d5e6f.${TOKEN}`;

const el = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`no ${selector}`);
  return found;
};
const at = (hash: string): void => {
  window.history.pushState(null, "", `/staff/reset-password?a=1${hash}`);
};
/** Presses it; true when the browser is left to follow the link itself (which jsdom then doesn't). */
function press(selector: string, how: MouseEventInit = {}): boolean {
  let left = false;
  window.addEventListener(
    "click",
    (e) => {
      left = !e.defaultPrevented;
      e.preventDefault();
    },
    { once: true },
  );
  el(selector).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...how }));
  return left;
}

describe("[P5-14] the skip link used before the page has read its emailed link", () => {
  const scrolled = vi.fn();
  beforeAll(() => {
    // jsdom has no scrollIntoView.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.id);
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- our own constant, as the browser runs it
    (new Function(HEAD_SCRIPT) as () => void)();
  });
  afterAll(() => {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });
  beforeEach(() => {
    scrolled.mockClear();
    document.body.innerHTML =
      '<a id="skip" href="#main"><b>Skip to content</b></a><a id="away" href="/help">Help</a>' +
      '<a id="part" href="#other">Part</a><button>Save</button><main id="main"></main>';
  });

  it.each([PASSWORD_LINK, ID_LINK])(
    "goes to the content itself and leaves %s in the address, for the page to read",
    (link) => {
      at(link);
      const { href } = window.location;
      const entries = window.history.length;
      expect(press("#skip b")).toBe(false);
      expect(window.location.href).toBe(href);
      expect(window.history.length).toBe(entries);
      expect(el("#main")).toHaveFocus();
      expect(scrolled).toHaveBeenCalledExactlyOnceWith("main");
      // Not a control: no focus ring, and not in the Tab order.
      expect(el("#main")).toHaveAttribute(LANDING);
      expect(el("#main")).toHaveAttribute("tabindex", "-1");
    },
  );

  it("keeps a tabindex #main already has, and the token when #main hasn't arrived yet", () => {
    at(PASSWORD_LINK);
    el("#main").tabIndex = 0;
    press("#skip");
    expect(el("#main")).toHaveAttribute("tabindex", "0");
    el("#main").remove();
    expect(press("#skip")).toBe(false);
  });

  it.each([
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
  ])("leaves a press with %o to the browser", (how) => {
    at(PASSWORD_LINK);
    expect(press("#skip", how)).toBe(true);
    expect(el("#main")).not.toHaveFocus();
  });

  it("leaves every other press and every other fragment to the browser", () => {
    at(PASSWORD_LINK);
    for (const other of ["#away", "#part", "button"]) expect(press(other)).toBe(true);
    for (const hash of ["", "#main", "#birthday", `${PASSWORD_LINK}x`]) {
      at(hash);
      expect(press("#skip")).toBe(true);
    }
    expect(el("#main")).not.toHaveAttribute("tabindex");
  });
});
