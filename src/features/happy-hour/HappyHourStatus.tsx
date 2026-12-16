"use client";

import { useServerClock } from "@/features/offers-feed/clock";
import {
  type HappyHours,
  type HappyHourStatus as Status,
  happyHourStatus,
} from "@/lib/loyalty/happy-hour";

/**
 * The Overview's happy-hour card body (P3-09, PRODUCT §14): "On now: 2× gold until 17:00", the next window, paused or
 * none, on the server's clock in the browser, so it changes at a window's start and end while the page is open.
 */
export function HappyHourStatus({
  happyHours,
  serverNow,
  empty,
}: {
  happyHours: HappyHours | null;
  serverNow: string;
  /** What shows with no windows (the page's own empty state, with the owner's link). */
  empty: React.ReactNode;
}): React.JSX.Element {
  const json = useServerClock(serverNow, (ms) =>
    JSON.stringify(happyHourStatus(happyHours, new Date(ms))),
  );
  const status = JSON.parse(json) as Status;
  if (status.kind === "none") return <>{empty}</>;
  return (
    <p className="text-body" data-testid="overview-happy-hour-status" data-kind={status.kind}>
      {status.kind === "paused" ? (
        "Happy hours are paused."
      ) : status.kind === "on" ? (
        <>
          <strong className="text-gold-deep font-semibold">On now:</strong> {status.text}
        </>
      ) : (
        <>
          <span className="text-ink-2">Next:</span> {status.text}
        </>
      )}
    </p>
  );
}
