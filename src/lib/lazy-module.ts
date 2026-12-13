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
