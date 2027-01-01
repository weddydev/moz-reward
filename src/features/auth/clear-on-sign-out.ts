import { lazyModule } from "@/lib/lazy-module";

/** The clean-up's code: every storage key and cache the app writes (`clear-device.ts`), about 8 KB gzip. */
const loadClearDevice = lazyModule(() => import("./clear-device"));

/** How long an ended sign-out waits for that code before it clears the device the blunt way. */
export const CLEAR_CODE_TIMEOUT_MS = 5_000;

/**
 * Sign-out's clean-up, fetched on the press and not before: the shop and admin menus have the button on every page, so
 * a static import put this code in every page's initial JS. Call it as the press starts (the code arrives while the
 * session ends) and the function it returns once the session has really ended.
 *
 * The session is over by then, so the clean-up may never be skipped. Without its code (a deploy replaced the chunk in
 * an old tab, the connection dropped) all of this site's storage goes, device settings included; the cached card and
 * Wallet go on the page the sign-out leads to (`CardCacheGuard`, signed out).
 */
export function prepareDeviceClear(): () => Promise<void> {
  const code = loadClearDevice().catch((err: unknown) => {
    // Offline it is expected; online it is worth knowing about (as `endSession` does for its own chunk).
    if (navigator.onLine && typeof globalThis.reportError === "function")
      globalThis.reportError(err);
    return null;
  });
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooSlow = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, CLEAR_CODE_TIMEOUT_MS);
    });
    const mod = await Promise.race([code, tooSlow]);
    clearTimeout(timer);
    if (mod) await mod.clearAccountDataOnDevice();
    else clearAllStorage();
  };
}

function clearAllStorage(): void {
  for (const storage of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      storage().clear();
    } catch {
      // Storage blocked: nothing was stored there either.
    }
  }
}
