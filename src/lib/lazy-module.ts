import { useEffect, useEffectEvent, useState } from "react";
import { isChunkLoadError, reportUnlessChunkLoad } from "./chunk-load";

/**
 * A module fetched on demand, once: every call shares one `import()`, so a preload on intent (pointerdown, focus) and
 * the opening itself fetch it once. A failed fetch is forgotten, so the next call tries again (offline, then back).
 */
export function lazyModule<M>(load: () => Promise<M>): () => Promise<M> {
  let pending: Promise<M> | null = null;
  return () => {
    pending ??= load().catch((err: unknown) => {
      pending = null;
      throw err;
    });
    return pending;
  };
}

/**
 * The module `load` fetches, once `wanted` has been true (null until it has loaded; kept after `wanted` turns false).
 * Code a page needs only when something opens (a sheet, the security check) stays out of its initial JS (P4-10
 * criterion 6). A chunk that can't be fetched (offline, a deploy replaced it) calls `onChunkFail`, so the caller can say
 * so and close what it opened; any other failure is a bug and is reported (`reportUnlessChunkLoad`).
 */
export function useLazyModule<M>(
  load: () => Promise<M>,
  wanted: boolean,
  onChunkFail?: () => void,
): M | null {
  const [mod, setMod] = useState<{ value: M } | null>(null);
  const chunkFailed = useEffectEvent(() => {
    onChunkFail?.();
  });
  const needed = wanted && mod === null;
  useEffect(() => {
    if (!needed) return;
    let live = true;
    load()
      .then((value) => {
        if (live) setMod({ value });
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (isChunkLoadError(err)) chunkFailed();
        else reportUnlessChunkLoad(err);
      });
    return () => {
      live = false;
    };
  }, [needed, load]);
  return mod?.value ?? null;
}

/**
 * Loads a module after the page and hands it to `use`, for code the page fetches on its own (no press to try again;
 * P5-C close MEDIUM). A failed load is never dropped (ENGINEERING §17): it goes to `window.reportError`, which the
 * browser Sentry's global handler captures, named by `what` with the import's error as the cause, and the load is
 * tried once more on the next `online` event or the next time the tab becomes visible while online (a tab left open
 * across a deploy that removed the chunk, or a connection that dropped mid-fetch). A second failure is reported too
 * and left: no loop; the next page load tries again. Returns the cancel (listeners removed, a late load not used).
 */
export function loadWithOneRetry<M>(
  load: () => Promise<M>,
  use: (mod: M) => void,
  what: string,
): () => void {
  let live = true;
  let stopWaiting = (): void => undefined;

  const report = (err: unknown, attempt: number): void => {
    const error = new Error(`${what} failed to load (attempt ${String(attempt)})`, { cause: err });
    if (typeof globalThis.reportError === "function") globalThis.reportError(error);
    else
      setTimeout(() => {
        throw error;
      }, 0);
  };

  const attempt = (n: number): void => {
    load()
      .then(
        (mod) => {
          if (live) use(mod);
        },
        (err: unknown) => {
          if (!live) return;
          report(err, n);
          if (n === 1) waitThenRetry();
        },
      )
      .catch(reportUnlessChunkLoad); // `use` itself threw: a bug, reported
  };

  const waitThenRetry = (): void => {
    const onOnline = (): void => {
      retry();
    };
    const onVisible = (): void => {
      if (document.visibilityState === "visible" && navigator.onLine) retry();
    };
    const retry = (): void => {
      stopWaiting();
      attempt(2);
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    stopWaiting = () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  };

  attempt(1);
  return () => {
    live = false;
    stopWaiting();
  };
}
