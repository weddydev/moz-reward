// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEAD_SCRIPT } from "./head-script";
import { JS_ATTRIBUTE } from "./preferences-prepaint";

describe("[P0-10] HEAD_SCRIPT", () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-reduce-motion");
  });

  it("runs both parts: no throw, and the stored motion choice still lands on <html>", () => {
    localStorage.setItem("moz:motion", "reduce");
    expect(() => {
      // Our own constant, run the way the browser runs the inline <script>.
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      (new Function(HEAD_SCRIPT) as () => void)();
    }).not.toThrow();
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe("true");
  });

  it("[P5-14] marks <html data-js>, which hides the ingot's gold until it pours (iOS 16.4 has no `scripting` query)", () => {
    document.documentElement.removeAttribute(JS_ATTRIBUTE);
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(HEAD_SCRIPT) as () => void)();
    expect(document.documentElement.hasAttribute(JS_ATTRIBUTE)).toBe(true);
    const css = readFileSync("src/components/motion/ingot-pour.css", "utf8");
    expect(css).toContain(`html[${JS_ATTRIBUTE}] .ingot-pour[data-ingot-state="pending"]`);
    expect(css).not.toMatch(/@media[^{]*scripting/);
  });
});

describe("[P5-03] HEAD_SCRIPT: what the install flow must catch before React", () => {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(HEAD_SCRIPT) as () => void;
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    delete window.__mozInstall;
  });

  it("[P5-03] keeps an install prompt offered before hydration, and the browser's own bar away", () => {
    run();
    const offer = new Event("beforeinstallprompt", { cancelable: true });
    window.dispatchEvent(offer);
    expect(window.__mozInstall).toBe(offer);
    expect(offer.defaultPrevented).toBe(true);
  });

  it("[P5-03][P5-04] remembers for the session that our Android app opened the page; an ordinary referrer isn't it", () => {
    const referrer = vi.spyOn(document, "referrer", "get");
    // Another Android app's link (a sign-in email opened from Gmail) isn't our app either (P5-04).
    for (const other of [
      "https://example.com/android-app://x",
      "android-app://com.google.android.gm/",
    ]) {
      referrer.mockReturnValue(other);
      run();
      expect(sessionStorage.getItem("moz:android-app")).toBeNull();
    }
    referrer.mockReturnValue("android-app://com.mozrewards.app/");
    run();
    expect(sessionStorage.getItem("moz:android-app")).toBe("1");
  });
});
