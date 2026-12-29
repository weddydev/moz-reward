"use client";

import { useServerClock } from "@/features/offers-feed/clock";
import { type CountryCode, ruleClock } from "@/lib/countries";
import {
  type HappyHours,
  type HappyHourStatus as Status,
  happyHourStatus,
} from "@/lib/loyalty/happy-hour";

/**
 * The Overview's happy-hour card body (P3-09, PRODUCT §14): "On now: 2× gold until 17:00", the next window, paused or
 * none, on the server's clock in the browser, so it changes at a window's start and end while the page is open. The
 * windows are on the shop's own time (IC-3); a shop outside the UK whose hours are still on London's reads
 * "(London time)" after them, until its owner saves them again.
 */
export function HappyHourStatus({
  happyHours,
  serverNow,
  country = "GB",
  empty,
}: {
  happyHours: HappyHours | null;
  serverNow: string;
  country?: CountryCode;
  /** What shows with no windows (the page's own empty state, with the owner's link). */
  empty: React.ReactNode;
}): React.JSX.Element {
  const json = useServerClock(serverNow, (ms) =>
    JSON.stringify(happyHourStatus(happyHours, new Date(ms))),
  );
  const status = JSON.parse(json) as Status;
  if (status.kind === "none") return <>{empty}</>;
  const clock = country === "GB" || happyHours?.clock ? "" : ` (${ruleClock(country)})`;
  return (
    <p className="text-body" data-testid="overview-happy-hour-status" data-kind={status.kind}>
      {status.kind === "paused" ? (
        "Happy hours are paused."
      ) : status.kind === "on" ? (
        <>
          <strong className="text-gold-deep font-semibold">On now:</strong> {status.text}
          {clock}
        </>
      ) : (
        <>
          <span className="text-ink-2">Next:</span> {status.text}
          {clock}
        </>
      )}
    </p>
  );
}
