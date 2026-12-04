import { useSyncExternalStore } from "react";
import type { LngLat } from "@/lib/geo";

/**
 * Where the customer said they are, for as long as this page stays loaded (P3-05, plan §4): in memory only, never in
 * storage, a URL or a cookie. A reload asks again.
 */
let position: LngLat | null = null;
const listeners = new Set<() => void>();

export function setPosition(next: LngLat | null): void {
  position = next;
  for (const l of listeners) l();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const usePosition = (): LngLat | null =>
  useSyncExternalStore(
    subscribe,
    () => position,
    () => null,
  );
