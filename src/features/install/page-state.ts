import type { InstallMode } from "@/lib/install-mode";
import { isIosDevice } from "@/lib/push-support";

/**
 * What the install pages (`/install`, `/install/shops`; DI-06) show. The install rules stay the P5-03 store's
 * (`mode`); this adds only what a page whose one job is installing must also answer: a phone that can't be offered a
 * prompt still gets steps (never a dead tap), a computer gets a QR for the phone, and an installed app says so.
 */
export type InstallPageState =
  | "pending"
  | "prompt"
  | "ios-guide"
  | "ios-other"
  | "menu"
  | "desktop-qr"
  | "installed"
  | "success";

export type PageInput = {
  /** React owns the page: before that, the server's "Install now" button shows. */
  hydrated: boolean;
  mode: InstallMode;
  /** Running as the installed app (standalone) or inside our Android app. */
  inApp: boolean;
  /** `appinstalled` fired this visit (installed from the browser's own menu, or our prompt). */
  appInstalled: boolean;
  /** Our prompt was accepted this visit. */
  accepted: boolean;
  /** The browser offered its prompt this visit and it was used: it isn't offered again until a reload. */
  promptSpent: boolean;
  ios: boolean;
  mobile: boolean;
};

export function installPageState(s: PageInput): InstallPageState {
  if (!s.hydrated) return "pending";
  if (s.accepted) return "success";
  if (s.inApp || s.appInstalled) return "installed";
  if (s.mode === "prompt") return "prompt";
  if (s.mode === "ios-guide") return "ios-guide";
  if (s.ios) return "ios-other";
  if (s.mobile || s.promptSpent) return "menu";
  return "desktop-qr";
}

/** A phone or tablet browser: Android (Chrome, Samsung Internet, Firefox), iPhone, iPad (which may say Macintosh). */
export function isMobileBrowser(nav: { userAgent: string; maxTouchPoints?: number }): boolean {
  return isIosDevice(nav) || /Android|Mobi/i.test(nav.userAgent);
}
