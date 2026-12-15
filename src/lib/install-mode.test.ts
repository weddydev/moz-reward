import { describe, expect, it } from "vitest";
import { chipVisible, dismissedAt, INSTALLED, installMode, isIosSafari } from "./install-mode";

const NOTHING = { standalone: false, androidApp: false, iosSafari: false, promptReady: false };
const DAY = 24 * 60 * 60 * 1000;

describe("[P1-02] the install button (fix-qa-1212 Visitor 4)", () => {
  it("[fix-qa-1212] hidden once installed, whatever the browser offers", () => {
    expect(installMode({ ...NOTHING, standalone: true, promptReady: true })).toBe("hidden");
    expect(installMode({ ...NOTHING, standalone: true, iosSafari: true })).toBe("hidden");
  });

  it("[fix-qa-1212] the browser's own prompt when it offered one; the iOS guide on iPhone/iPad; else nothing", () => {
    expect(installMode({ ...NOTHING, promptReady: true })).toBe("prompt");
    expect(installMode({ ...NOTHING, iosSafari: true })).toBe("ios-guide");
    expect(installMode(NOTHING)).toBe("hidden");
  });
});

describe("[P5-03] install rules", () => {
  it("[P5-03] hidden inside the Android app", () => {
    expect(installMode({ ...NOTHING, androidApp: true, promptReady: true })).toBe("hidden");
  });

  it("[P5-03] the guide is for Safari on iPhone and iPad only", () => {
    const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15";
    const safari = `${ios} (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1`;
    const mac =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
    expect(isIosSafari({ userAgent: safari, maxTouchPoints: 5 })).toBe(true);
    // iPadOS says it is a Mac; a real Mac has no touch.
    expect(isIosSafari({ userAgent: mac, maxTouchPoints: 5 })).toBe(true);
    expect(isIosSafari({ userAgent: mac, maxTouchPoints: 0 })).toBe(false);
    for (const other of [
      `${ios} (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1`,
      `${ios} (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15`,
      `${ios} (KHTML, like Gecko) Version/18.0 EdgiOS/131.0 Mobile/15E148 Safari/604.1`,
      `${ios} (KHTML, like Gecko) GSA/345.0 Mobile/15E148 Safari/604.1`,
      `${ios} (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0`,
      `${ios} (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0]`,
      `${ios} (KHTML, like Gecko) Mobile/15E148`,
    ])
      expect(isIosSafari({ userAgent: other, maxTouchPoints: 5 }), other).toBe(false);
  });

  it("[P5-03] a dismissal hides the chip for 14 days: day 13 hidden, day 14 shown", () => {
    const then = Date.UTC(2026, 11, 1, 9);
    const memory = dismissedAt(then);
    expect(chipVisible("prompt", memory, then)).toBe(false);
    expect(chipVisible("prompt", memory, then + 13 * DAY)).toBe(false);
    expect(chipVisible("prompt", memory, then + 14 * DAY - 1)).toBe(false);
    expect(chipVisible("prompt", memory, then + 14 * DAY)).toBe(true);
    expect(chipVisible("ios-guide", memory, then + 13 * DAY)).toBe(false);
    expect(chipVisible("ios-guide", memory, then + 14 * DAY)).toBe(true);
  });

  it("[P5-03] nothing remembered, junk, or a dismissal in the future shows it; installed and no path never do", () => {
    expect(chipVisible("prompt", null, 1)).toBe(true);
    expect(chipVisible("prompt", "dismissed:soon", 1)).toBe(true);
    expect(chipVisible("prompt", dismissedAt(5 * DAY), DAY)).toBe(true);
    expect(chipVisible("prompt", INSTALLED, 400 * DAY)).toBe(false);
    expect(chipVisible("hidden", null, 1)).toBe(false);
  });
});
