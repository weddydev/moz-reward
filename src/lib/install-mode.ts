import { isIosDevice } from "./push-support";

/**
 * The install rules (P5-03, PRODUCT §18; first built for the landing page's button, fix-qa-1212 Visitor 4). Already
 * installed, or inside the Android app → nothing. A browser that offered its own install prompt (Android and desktop
 * Chrome/Edge: `beforeinstallprompt`) → that prompt. iPhone/iPad Safari has no install API → the Share → Add to Home
 * Screen guide. Anything else can't install a web app → nothing.
 */
export type InstallMode = "hidden" | "prompt" | "ios-guide";

export function installMode(s: {
  standalone: boolean;
  /** Opened by the Android app (Trusted Web Activity) this session. */
  androidApp: boolean;
  iosSafari: boolean;
  promptReady: boolean;
}): InstallMode {
  if (s.standalone || s.androidApp) return "hidden";
  if (s.promptReady) return "prompt";
  return s.iosSafari ? "ios-guide" : "hidden";
}

/** Browsers and apps on iOS that aren't Safari but may carry its `Version/… Safari/…` tokens. */
const OTHER_IOS_BROWSER =
  /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|DuckDuckGo|Ddg\/|YaBrowser|FBAN|FBAV|Instagram|Line\/|Snapchat|Pinterest|LinkedInApp|TikTok|musical_ly/;

/** Safari itself on iPhone/iPad: the guide's steps name Safari's own toolbar. In-app browsers have no `Version/`. */
export function isIosSafari(nav: { userAgent: string; maxTouchPoints?: number }): boolean {
  return (
    isIosDevice(nav) &&
    /Version\/\S+ .*Safari\//.test(nav.userAgent) &&
    !OTHER_IOS_BROWSER.test(nav.userAgent)
  );
}

/** What this device remembers about installing: `installed`, or `dismissed:<when, ms>`. */
export const INSTALL_KEY = "moz:install";
const DISMISSED_FOR_MS = 14 * 24 * 60 * 60 * 1000;

export const INSTALLED = "installed";
export const dismissedAt = (now: number): string => `dismissed:${String(now)}`;

/**
 * Whether the header chip shows. It stays away once the app was installed from here, and for 14 days after a
 * dismissal. A dismissal in the future (the device's clock was wrong) doesn't count, or it might never end.
 */
export function chipVisible(mode: InstallMode, remembered: string | null, now: number): boolean {
  if (mode === "hidden" || remembered === INSTALLED) return false;
  const at = /^dismissed:(\d+)$/.exec(remembered ?? "")?.[1];
  if (at === undefined) return true;
  const age = now - Number(at);
  return age < 0 || age >= DISMISSED_FOR_MS;
}
