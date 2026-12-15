/**
 * An Android app's built-in WebView (P5-02; PRODUCT §18 "TWA fallback"): Android adds `; wv)` to the device part of its
 * user agent. Google refuses sign-in there and Web Push doesn't exist, so the screens offer the email link and the
 * inbox instead. Chrome, Custom Tabs and the installed app send Chrome's own name and are not matched. Only for what a
 * screen offers, never for access: anyone can send any user agent.
 */
export function isAndroidWebView(userAgent: string | null | undefined): boolean {
  return /\(Linux;[^)]*\bAndroid\b[^)]*;\s*wv\)/.test((userAgent ?? "").slice(0, 512));
}
