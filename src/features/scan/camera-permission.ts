/**
 * Camera permission detection and per-browser unblock steps (DI-07). The Permissions API (`navigator.permissions`)
 * is available on Chrome/Edge/Firefox but not Safari; on Safari we infer denied from the error timing.
 */

type PermissionState = "granted" | "denied" | "prompt" | "unknown";

export async function queryCameraPermission(): Promise<PermissionState> {
  try {
    const status = await navigator.permissions.query({
      name: "camera",
    });
    return status.state;
  } catch {
    return "unknown";
  }
}

export function watchCameraPermission(cb: (state: PermissionState) => void): (() => void) | null {
  let status: PermissionStatus | null = null;
  let cancelled = false;

  const handler = () => {
    if (!cancelled && status) cb(status.state);
  };

  navigator.permissions
    .query({ name: "camera" })
    .then((s) => {
      if (cancelled) return;
      status = s;
      s.addEventListener("change", handler);
    })
    .catch(() => {
      // No Permissions API (Safari): no watch, the visibility listener covers it.
    });

  return () => {
    cancelled = true;
    if (status) status.removeEventListener("change", handler);
  };
}

export type DetectedBrowser =
  | "chrome-android"
  | "android-app"
  | "ios-safari"
  | "ios-app"
  | "desktop-chrome"
  | "desktop-edge"
  | "other";

export function detectBrowser(): DetectedBrowser {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "other";
  const ua = navigator.userAgent;
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && (navigator as { standalone?: boolean }).standalone === true);

  const isIos = /iP(hone|ad|od)/.test(ua) || (/Mac/.test(ua) && "ontouchend" in document);
  if (isIos) return standalone ? "ios-app" : "ios-safari";

  const isAndroid = /Android/i.test(ua);
  if (isAndroid) return standalone ? "android-app" : "chrome-android";

  if (/Edg\//i.test(ua)) return "desktop-edge";
  if (/Chrome/i.test(ua)) return "desktop-chrome";

  return "other";
}

export interface UnblockStep {
  instruction: string;
}

export function unblockSteps(browser: DetectedBrowser): UnblockStep[] {
  switch (browser) {
    case "chrome-android":
      return [
        { instruction: "Tap the lock icon (or tune icon) left of the address bar." },
        { instruction: "Tap Permissions, then Camera." },
        { instruction: "Change it to Allow." },
      ];
    case "android-app":
      return [
        { instruction: "Tap \u22ee (menu) at the top right, then Site settings." },
        { instruction: "Tap Camera, then change it to Allow." },
        {
          instruction:
            "If that doesn\u2019t work: open your phone\u2019s Settings \u2192 Apps \u2192 Moz Rewards \u2192 Permissions \u2192 Camera \u2192 Allow.",
        },
      ];
    case "ios-safari":
      return [
        { instruction: "Tap aA in the address bar, then Website Settings." },
        { instruction: "Set Camera to Allow." },
        {
          instruction:
            "Or: tap \u201cReload and ask again\u201d below \u2014 Safari will ask for the camera again.",
        },
      ];
    case "ios-app":
      return [
        { instruction: "Open Settings on your iPhone." },
        { instruction: "Scroll down and tap Safari, then Camera." },
        {
          instruction: "Change it to Ask, then come back and tap \u201cReload and ask again\u201d.",
        },
      ];
    case "desktop-chrome":
      return [
        { instruction: "Click the lock icon (or tune icon) in the address bar." },
        { instruction: "Click Camera, then change it to Allow." },
        { instruction: "Click \u201cTry again\u201d below." },
      ];
    case "desktop-edge":
      return [
        { instruction: "Click the lock icon in the address bar." },
        { instruction: "Click Permissions for this site." },
        { instruction: "Set Camera to Allow, then click \u201cTry again\u201d below." },
      ];
    case "other":
      return [
        { instruction: "Open your browser\u2019s site settings for this page." },
        { instruction: "Find the Camera permission and change it to Allow." },
        { instruction: "Then tap \u201cTry again\u201d below." },
      ];
  }
}

/** After a NotAllowedError, tell "dismissed" (the prompt closed without a decision) from "blocked" (truly denied). */
export async function classifyDenial(): Promise<"denied" | "dismissed"> {
  const state = await queryCameraPermission();
  if (state === "denied") return "denied";
  if (state === "prompt" || state === "granted") return "dismissed";
  // "unknown" (Safari): default to "dismissed" (re-ask is harmless).
  return "dismissed";
}
