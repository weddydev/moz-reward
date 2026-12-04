"use client";

import type { LngLat } from "@/lib/geo";
import { distanceLabel, metresBetween } from "@/lib/offers/feed";
import { usePosition } from "./position";

/** How far the shop is, when the customer used Near me on this visit. Worked out here; nothing is sent. */
export function Distance({ to }: { to: LngLat }): React.JSX.Element | null {
  const position = usePosition();
  if (!position) return null;
  return <span data-testid="offer-distance"> · {distanceLabel(metresBetween(position, to))}</span>;
}
