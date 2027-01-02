// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HEAD_SCRIPT } from "./head-script";
import { readLinkFragment, takeLinkFragment } from "./link-fragment";

const TOKEN = "Ab1_-".repeat(8) + "xyz";
const PAGE = "/staff/reset-password?a=1";
const PASSWORD_LINK = `#${TOKEN}`;
const ID_LINK = `#0b6f3c1e-8f5a-4d2b-9c7e-1a2b3c4d5e6f.${TOKEN}`;

/** What the page does once it has read its link. */
const dropReadLink = (): void => {
  takeLinkFragment(() => undefined)();
};
const at = (hash: string): void => {
  window.history.pushState(null, "", `${PAGE}${hash}`);
};
/** The address and its history entry at the press itself, before the browser follows the link. */
function press(selector: string): string {
  let then = "";
  const look = (e: Event): void => {
    then = window.location.href;
    e.preventDefault();
  };
  window.addEventListener("click", look, { once: true });
  document.querySelector<HTMLElement>(selector)?.click();
  window.removeEventListener("click", look);
  return then;
}

describe("[P5-14] the skip link used before the page is hydrated", () => {
  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- our own constant, as the browser runs it
    (new Function(HEAD_SCRIPT) as () => void)();
  });
  beforeEach(() => {
    document.body.innerHTML =
      '<a id="skip" href="#main"><b>Skip to content</b></a><a id="away" href="/help">Help</a>' +
      '<button>Save</button><main id="main"></main>';
  });
  afterEach(() => {
    dropReadLink();
  });

  it.each([PASSWORD_LINK, ID_LINK])(
    "takes the secret of %s out of this history entry at once and keeps it for the page",
    (link) => {
      at(link);
      const entries = window.history.length;
      const href = press("#skip b");
      expect(href).not.toContain(TOKEN);
      expect(href).toMatch(/\/staff\/reset-password\?a=1$/);
      expect(window.history.length).toBe(entries);
      at("#main");
      expect(readLinkFragment()).toBe(link);
    },
  );

  it("leaves every other press and every other fragment alone", () => {
    at(PASSWORD_LINK);
    for (const other of ["#away", "button"]) expect(press(other)).toContain(PASSWORD_LINK);
    for (const hash of ["#birthday", "#broken", `${PASSWORD_LINK}x`]) {
      at(hash);
      expect(press("#skip")).toContain(hash);
    }
    at("#main");
    expect(readLinkFragment()).toBe("");
  });

  it("a link in the address wins over an earlier one; once read, nothing is kept", () => {
    at(ID_LINK);
    press("#skip");
    at(PASSWORD_LINK);
    expect(readLinkFragment()).toBe(PASSWORD_LINK);
    at("#main");
    expect(readLinkFragment()).toBe(ID_LINK);
    dropReadLink();
    expect(readLinkFragment()).toBe("");
    expect(Object.values(window)).not.toContain(ID_LINK);
  });
});
