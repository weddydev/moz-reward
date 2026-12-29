import { useSyncExternalStore } from "react";
import type { CountryCode } from "@/lib/countries";
import type { LngLat } from "@/lib/geo";

/**
 * Where the customer said they are, for as long as this page stays loaded (P3-05, plan §4): in memory only, never in
 * storage, a URL or a cookie. A reload asks again.
 */
/** `country`: the page's country when it was given (IC-2); another country's page asks again. */
type Position = { at: LngLat; country: CountryCode | null };
let position: Position | null = null;
const listeners = new Set<() => void>();

export function setPosition(at: LngLat, country: CountryCode | null): void {
  position = { at, country };
  for (const l of listeners) l();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Without a country: the position wherever it was given (the offer page's distance). */
export const usePosition = (country?: CountryCode | null): LngLat | null =>
  useSyncExternalStore(
    subscribe,
    () =>
      position && (country === undefined || position.country === country) ? position.at : null,
    () => null,
  );
