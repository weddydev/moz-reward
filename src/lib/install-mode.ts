/**
 * fix-qa-1212 Visitor 4: what the shop page's "Install the app" offers on this browser (the install flows of P5-03,
 * pulled forward for the button only). Already installed → nothing. A browser that offered its own install prompt
 * (Android and desktop Chrome/Edge: `beforeinstallprompt`) → the button opens it. iPhone/iPad Safari has no install
 * API → the button opens the Share → Add to Home Screen guide. Anything else can't install a web app → nothing.
 */
export type InstallMode = "hidden" | "prompt" | "ios-guide";

export function installMode(s: {
  standalone: boolean;
  ios: boolean;
  promptReady: boolean;
}): InstallMode {
  if (s.standalone) return "hidden";
  if (s.promptReady) return "prompt";
  return s.ios ? "ios-guide" : "hidden";
}
