import { OUR_APP_REFERRER } from "./android-app";

/**
 * The part of the install flow (P5-03) that can't wait for React, run in the inline <head> script on every page:
 * - Chrome may fire `beforeinstallprompt` before the page hydrates, and fires it once: it is kept on `window`
 *   (`preventDefault` also keeps Chrome's own install bar away; our chip offers the same prompt).
 * - Our Android app opens its first page with its own `android-app://` referrer (`android-app.ts`), which the next page no longer has, and
 *   the first page may not be a customer page (sign-in): remembered for the session.
 */
export const ANDROID_APP_KEY = "moz:android-app";

/** Chrome's install prompt event (not in the DOM typings). */
export type InstallPromptEvent = Event & {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

declare global {
  interface Window {
    /** The install prompt the browser offered and nobody has used yet. */
    __mozInstall?: InstallPromptEvent | null;
  }
}

export const INSTALL_SCRIPT = `(function(){addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__mozInstall=e});try{if(/${OUR_APP_REFERRER.source}/.test(document.referrer))sessionStorage.setItem(${JSON.stringify(ANDROID_APP_KEY)},"1")}catch(e){}})()`;
