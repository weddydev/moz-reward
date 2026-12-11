import { describe, expect, it } from "vitest";
import { browserFamily, DEVICE_BROWSER_FAMILIES, DEVICE_BROWSER_MAX } from "./device";

const UA = {
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  opera:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:132.0) Gecko/20100101 Firefox/132.0",
};

describe("[P4-08] browserFamily: the only part of the User-Agent a device signal keeps (C-102)", () => {
  it.each([
    [UA.iphoneSafari, "Safari"],
    [UA.iphoneChrome, "Chrome"],
    [UA.androidSamsung, "Samsung Internet"],
    [UA.windowsEdge, "Edge"],
    [UA.opera, "Opera"],
    [UA.macFirefox, "Firefox"],
  ])("%s → %s", (ua, family) => {
    expect(browserFamily(ua)).toBe(family);
  });

  it("anything unknown, empty or missing is Other: never a piece of the raw header", () => {
    expect(browserFamily("curl/8.4.0")).toBe("Other");
    expect(browserFamily("")).toBe("Other");
    expect(browserFamily(null)).toBe("Other");
    expect(browserFamily(`Evil/1.0 ${"x".repeat(5_000)}`)).toBe("Other");
  });

  it("every family fits the definer's bound (≤ 20 characters)", () => {
    for (const f of DEVICE_BROWSER_FAMILIES)
      expect(f.length).toBeLessThanOrEqual(DEVICE_BROWSER_MAX);
  });
});
