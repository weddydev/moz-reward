import { describe, expect, it } from "vitest";
import { installPageState, isMobileBrowser, type PageInput } from "./page-state";

const BASE: PageInput = {
  hydrated: true,
  mode: "hidden",
  inApp: false,
  appInstalled: false,
  accepted: false,
  promptSpent: false,
  ios: false,
  mobile: false,
};
const at = (over: Partial<PageInput>): string => installPageState({ ...BASE, ...over });

describe("[DI-06] the install page's state per platform", () => {
  it("[DI-06] before hydration: the server's Install now button (pending)", () => {
    expect(at({ hydrated: false, mode: "prompt" })).toBe("pending");
  });

  it("[DI-06] Android and desktop Chrome/Edge with the browser's prompt → prompt", () => {
    expect(at({ mode: "prompt", mobile: true })).toBe("prompt");
    expect(at({ mode: "prompt" })).toBe("prompt");
  });

  it("[DI-06] iPhone/iPad Safari → the Add to Home Screen guide; another iOS browser → open in Safari", () => {
    expect(at({ mode: "ios-guide", ios: true, mobile: true })).toBe("ios-guide");
    expect(at({ ios: true, mobile: true })).toBe("ios-other");
  });

  it("[DI-06] a phone browser with no prompt (Samsung Internet, Firefox Android) → the browser menu steps", () => {
    expect(at({ mobile: true })).toBe("menu");
  });

  it("[DI-06] the prompt was used or dismissed this visit → menu steps, on a phone and on a computer", () => {
    expect(at({ promptSpent: true, mobile: true })).toBe("menu");
    expect(at({ promptSpent: true })).toBe("menu");
  });

  it("[DI-06] a computer with no prompt → the QR of the page", () => {
    expect(at({})).toBe("desktop-qr");
  });

  it("[DI-06] inside the installed app or after appinstalled → installed; a prompt accepted here → success", () => {
    expect(at({ inApp: true, mode: "hidden", ios: true })).toBe("installed");
    expect(at({ appInstalled: true, mobile: true })).toBe("installed");
    expect(at({ accepted: true, appInstalled: true, mobile: true })).toBe("success");
  });

  it("[DI-06] reads phones from the user agent: Android, iPhone, Samsung Internet, Firefox Android; not desktops", () => {
    const ua = (userAgent: string, maxTouchPoints = 0): boolean =>
      isMobileBrowser({ userAgent, maxTouchPoints });
    expect(
      ua(
        "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
      ),
    ).toBe(true);
    expect(
      ua(
        "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36",
      ),
    ).toBe(true);
    expect(ua("Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0")).toBe(true);
    expect(
      ua("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Safari/604.1"),
    ).toBe(true);
    // An iPad says Macintosh; its touch points give it away.
    expect(
      ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15", 5),
    ).toBe(true);
    expect(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15")).toBe(
      false,
    );
    expect(
      ua("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36 Edg/131.0"),
    ).toBe(false);
  });
});
