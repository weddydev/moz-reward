import { describe, expect, it } from "vitest";
import { base64UrlToBytes, explainerVisible, isIosDevice, sameKey } from "./push-support";

describe("[P3-07] push support helpers", () => {
  it("[P3-07] decodes base64url keys (no padding, URL alphabet)", () => {
    expect([...base64UrlToBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
    expect(base64UrlToBytes("")).toHaveLength(0);
  });

  it("[P3-07] MUST 1: a subscription made with another application server key is told apart (the client re-subscribes)", () => {
    const key = new Uint8Array([4, 1, 2, 3]);
    expect(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key)).toBe(true);
    expect(sameKey(new Uint8Array([4, 1, 2, 9]).buffer, key)).toBe(false);
    expect(sameKey(new Uint8Array([4, 1, 2]).buffer, key)).toBe(false);
    expect(sameKey(null, key)).toBe(false);
    expect(sameKey(undefined, key)).toBe(false);
  });

  it("[P3-07] iOS is iPhone, iPad, or iPadOS's desktop user agent with touch; a Mac or Android is not", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
    expect(isIosDevice({ userAgent: iphone })).toBe(true);
    expect(isIosDevice({ userAgent: mac, maxTouchPoints: 5 })).toBe(true);
    expect(isIosDevice({ userAgent: mac, maxTouchPoints: 0 })).toBe(false);
    expect(isIosDevice({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131" })).toBe(
      false,
    );
  });

  it("[P3-07] the explainer waits for points, never returns after Not now, and never shows when push is on, denied or unavailable", () => {
    const base = { state: "off" as const, dismissed: false, hasPoints: true };
    expect(explainerVisible(base)).toBe(true);
    expect(explainerVisible({ ...base, state: "needs-install" })).toBe(true);
    expect(explainerVisible({ ...base, hasPoints: false })).toBe(false);
    expect(explainerVisible({ ...base, dismissed: true })).toBe(false);
    for (const state of ["on", "denied", "unsupported", null] as const)
      expect(explainerVisible({ ...base, state })).toBe(false);
  });
});
