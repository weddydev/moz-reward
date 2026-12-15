// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEAD_SCRIPT } from "./head-script";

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

  it("[P5-03] remembers for the session that the Android app opened the page; an ordinary referrer isn't it", () => {
    const referrer = vi.spyOn(document, "referrer", "get");
    referrer.mockReturnValue("https://example.com/android-app://x");
    run();
    expect(sessionStorage.getItem("moz:android-app")).toBeNull();
    referrer.mockReturnValue("android-app://uk.example.rewards/");
    run();
    expect(sessionStorage.getItem("moz:android-app")).toBe("1");
  });
});
