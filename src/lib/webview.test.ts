import { describe, expect, it } from "vitest";
import { isAndroidWebView } from "./webview";

const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 8";
const TAIL = "AppleWebKit/537.36 (KHTML, like Gecko)";

describe("[P5-02] Android WebView detection", () => {
  it("[P5-02] knows a WebView by its wv token", () => {
    expect(
      isAndroidWebView(
        `${PIXEL} Build/UD1A; wv) ${TAIL} Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36`,
      ),
    ).toBe(true);
  });

  it("[P5-02] Chrome, Custom Tabs and the installed app are not WebViews (they send Chrome's own name)", () => {
    expect(isAndroidWebView(`${PIXEL}) ${TAIL} Chrome/131.0.0.0 Mobile Safari/537.36`)).toBe(false);
  });

  it("[P5-02] other browsers, look-alikes and a missing header are not WebViews", () => {
    expect(isAndroidWebView("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(false);
    expect(isAndroidWebView("Mozilla/5.0 (Windows NT 10.0; wv) Chrome/131")).toBe(false);
    expect(isAndroidWebView("Mozilla/5.0 (Linux; Android 14; wvphone) Chrome/131")).toBe(false);
    expect(isAndroidWebView(null)).toBe(false);
    expect(isAndroidWebView(undefined)).toBe(false);
    expect(isAndroidWebView("")).toBe(false);
  });
});
