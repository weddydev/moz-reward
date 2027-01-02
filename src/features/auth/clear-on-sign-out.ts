import { PERSONAL_CACHES } from "@/features/member-card/personal-caches";
import { lazyModule } from "@/lib/lazy-module";

/** The clean-up's code: every storage key and cache the app writes (`clear-device.ts`), about 8 KB gzip. */
const loadClearDevice = lazyModule(() => import("./clear-device"));

/** How long an ended sign-out waits for that code before it clears the device the blunt way. */
export const CLEAR_CODE_TIMEOUT_MS = 5_000;

/** How long the blunt way waits for the phone to delete the caches; the deletes go on after it. */
const CACHES_TIMEOUT_MS = 1_000;

/** Umami's own switch (`CookieNotice.tsx`): without it, another open tab would record again after a withdrawn consent. */
const KEPT_KEY = "umami.disabled";

/**
 * Sign-out's clean-up, fetched on the press and not before: the shop and admin menus have the button on every page, so
 * a static import put this code in every page's initial JS. Call it as the press starts (the code arrives while the
 * session ends) and the function it returns once the session has really ended.
 *
 * The session is over by then, so the clean-up may never be skipped. Without its code (a deploy replaced the chunk in
 * an old tab, the connection dropped, the tab is closed during the wait) the device is cleared the blunt way
 * (`clearBluntly`). That can't be left to the next page: offline it is the offline shell, which shows what is cached.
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
    const left = (): void => void clearBluntly();
    window.addEventListener("pagehide", left);
    const mod = await Promise.race([code, tooSlow]);
    window.removeEventListener("pagehide", left);
    clearTimeout(timer);
    if (mod) await mod.clearAccountDataOnDevice();
    else await clearBluntly();
  };
}

/**
 * All of this site's storage goes, device settings included, with the cached card, Wallet and photos; the worker is told
 * too, which voids answers still on their way, closes the notifications and ends push. Everything starts before the
 * first wait, so it also works on a page being closed.
 */
async function clearBluntly(): Promise<void> {
  for (const storage of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      const store = storage();
      for (const key of Object.keys(store)) if (key !== KEPT_KEY) store.removeItem(key);
    } catch {
      // Storage blocked: nothing was stored there either.
    }
  }
  try {
    navigator.serviceWorker.controller?.postMessage({ type: "signed-out" });
  } catch {
    // No worker on an insecure origin: nothing to tell.
  }
  await Promise.race([
    dropCaches(),
    new Promise((resolve) => {
      setTimeout(resolve, CACHES_TIMEOUT_MS);
    }),
  ]);
}

async function dropCaches(): Promise<void> {
  try {
    await Promise.all(PERSONAL_CACHES.map((name) => caches.delete(name)));
  } catch {
    // No Cache API, or the phone refused: the next page loaded online tries again (`CardCacheGuard`).
  }
}
