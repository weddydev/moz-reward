"use client";

import { MapPin } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useHydrated } from "@/lib/use-hydrated";

/**
 * "Add my location" on the points request (P4-08 rule 10, plan §2 "Location"; human H2, design check M5; PRODUCT
 * §19): never attached silently. The line is always visible; only a tap here asks the browser for the position (its
 * permission prompt appears then, if needed), and the position goes with the next request only. Not tapping, a
 * refusal, a timeout or an error sends nothing and never blocks the request; nothing is stored on the phone.
 */
export const LOCATION_LINE =
  "Add my location so the shop can check the request was made nearby. Optional.";
export const LOCATION_ADDED = "Location added for this request.";
export const LOCATION_UNAVAILABLE = "Location not available. You can still send the request.";

export type RequestPosition = { lat: number; lng: number; accuracy: number };

/** The page's geolocation, or null where there is none. */
const browserGeolocation = (): Geolocation | null =>
  typeof navigator !== "undefined" && "geolocation" in navigator ? navigator.geolocation : null;

/**
 * The browser's position, or null on refusal, timeout, error or a value out of range. (The default is a call, not an
 * `in` test: SWC refuses `in` inside a parameter default, KI-353.)
 */
export function askPosition(
  geo: Geolocation | null = browserGeolocation(),
): Promise<RequestPosition | null> {
  return new Promise((resolve) => {
    if (!geo) {
      resolve(null);
      return;
    }
    try {
      geo.getCurrentPosition(
        (p) => {
          const { latitude: lat, longitude: lng, accuracy } = p.coords;
          const ok =
            Number.isFinite(lat) &&
            Number.isFinite(lng) &&
            Number.isFinite(accuracy) &&
            Math.abs(lat) <= 90 &&
            Math.abs(lng) <= 180 &&
            accuracy >= 0;
          resolve(ok ? { lat, lng, accuracy: Math.min(accuracy, 100_000) } : null);
        },
        () => {
          resolve(null);
        },
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 0 },
      );
    } catch {
      resolve(null);
    }
  });
}

type State = "off" | "asking" | "added" | "unavailable";

export function RequestLocation({
  onChange,
}: {
  /** The position for the next request (null: none). The caller sends it once and forgets it. */
  onChange: (position: RequestPosition | null) => void;
}): React.JSX.Element {
  const [state, setState] = useState<State>("off");
  const hydrated = useHydrated(); // as "Request points" itself: a tap before hydration would be lost

  async function add(): Promise<boolean> {
    setState("asking");
    const position = await askPosition();
    onChange(position);
    setState(position ? "added" : "unavailable");
    return position !== null;
  }

  return (
    <div className="flex flex-col gap-2" data-testid="request-location">
      <p className="text-small text-ink-2 flex items-start gap-2">
        <Icon icon={MapPin} size={16} className="mt-0.5 shrink-0" />
        <span>{LOCATION_LINE}</span>
      </p>
      <div className="flex items-center gap-3">
        {state === "added" ? (
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            onClick={() => {
              onChange(null);
              setState("off");
            }}
            data-testid="request-location-remove"
          >
            Remove location
          </Button>
        ) : (
          <Button
            variant="ghost"
            size={46}
            celebrate={false}
            loading={state === "asking"}
            disabled={!hydrated}
            data-hydrating={hydrated ? undefined : ""}
            onClick={add}
            data-testid="request-location-add"
          >
            Add my location
          </Button>
        )}
        <p className="text-small text-ink-2" role="status" aria-live="polite">
          {state === "added" ? LOCATION_ADDED : state === "unavailable" ? LOCATION_UNAVAILABLE : ""}
        </p>
      </div>
    </div>
  );
}
