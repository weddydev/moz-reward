"use client";

import { Zap } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/Icon";
import { useServerClock } from "@/features/offers-feed/clock";
import { activeWindowAt, type HappyHours, multiplierLabel } from "@/lib/loyalty/happy-hour";
import type { ReactNode } from "react";

/**
 * "Happy hour now" (P3-09, PRODUCT §10): shown while one of the shop's windows is running, judged on the server's
 * clock in the browser (the page's own `serverNow` plus the measured offset), so it appears at the start and
 * disappears at the end without a reload, even on a cached page. Renders nothing outside a window, when paused or
 * without windows. `id` lets a card link name it in `aria-describedby` (the link's own label is fixed).
 */
export function HappyHourBadge({
  happyHours,
  serverNow,
  id,
  withMultiplier = false,
  compact = false,
  className,
  row,
}: {
  happyHours: HappyHours | null;
  /** The render's server time (ISO). */
  serverNow: string;
  id?: string;
  /** "Happy hour now · 2×" (counter views) instead of "Happy hour now". */
  withMultiplier?: boolean;
  /**
   * The bolt and "2×" only, the words hidden for assistive tech (a wallet card's top strip, where the full badge
   * squeezed the shop's name; P3-D close Q2 follow-up).
   */
  compact?: boolean;
  className?: string;
  /**
   * A row to sit in with badges that come first (a feed card's "Featured"): rendered only when it has something to
   * show, so an empty row never adds a gap.
   */
  row?: { className: string; leading: ReactNode };
}): React.JSX.Element | null {
  const percent = useServerClock(serverNow, (ms) =>
    String(activeWindowAt(happyHours ?? undefined, new Date(ms))?.percent ?? ""),
  );
  const badge =
    percent === "" ? null : (
      <Badge
        tone="happy-hour"
        icon={<Icon icon={Zap} size={14} />}
        className={className}
        data-testid="happy-hour-badge"
      >
        {compact ? (
          <>
            <span className="sr-only">Happy hour now · </span>
            {multiplierLabel(Number(percent))}
          </>
        ) : withMultiplier ? (
          `Happy hour now · ${multiplierLabel(Number(percent))}`
        ) : (
          "Happy hour now"
        )}
      </Badge>
    );
  if (row) {
    return row.leading || badge ? (
      <span className={row.className}>
        {row.leading}
        {badge}
      </span>
    ) : null;
  }
  // With an id the holder stays (empty outside a window), so the card's aria-describedby always names an element.
  return id === undefined ? (
    badge
  ) : (
    <span id={id} className="contents">
      {badge}
    </span>
  );
}
