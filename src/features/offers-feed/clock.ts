import { useCallback, useSyncExternalStore } from "react";
import { estimateOffset } from "@/lib/offers/countdown";

/**
 * The server's clock in the browser (P3-05). One ticker for every countdown on the page; a component re-renders
 * only when the value it shows changes.
 */
let offset: number | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => {
    for (const l of listeners) l();
  }, 1_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** `read` gets the server's time in ms and must return a primitive. `serverNow`: the render's server time. */
export function useServerClock<T extends string | boolean>(
  serverNow: string,
  read: (nowMs: number) => T,
): T {
  const rendered = Date.parse(serverNow);
  const start = useCallback(
    (listener: () => void) => {
      offset = estimateOffset(offset, rendered, Date.now());
      return subscribe(listener);
    },
    [rendered],
  );
  return useSyncExternalStore(
    start,
    () => read(offset === null ? rendered : Date.now() + offset),
    () => read(rendered),
  );
}
