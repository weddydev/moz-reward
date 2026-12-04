"use client";

import { formatDate } from "@/lib/format-date";
import { countdownText } from "@/lib/offers/countdown";
import type { OfferCard } from "@/lib/offers/feed";
import { useServerClock } from "./clock";

type Timed = Pick<OfferCard, "kind" | "endsAt">;

/** The end is exclusive: an offer that runs to midnight ends on the day before. */
const lastDay = (endsAt: string): string => formatDate(new Date(Date.parse(endsAt) - 1));

/** A Daily Drop counts down; another offer says its last day; both say "Ended" the moment they end. */
export function Ends({ offer, now }: { offer: Timed; now: string }): React.JSX.Element {
  const end = Date.parse(offer.endsAt);
  const text = useServerClock(now, (at) =>
    offer.kind === "daily_drop" || at >= end
      ? countdownText(end - at)
      : `Ends ${lastDay(offer.endsAt)}`,
  );
  return (
    <span className="tabular-nums" data-testid="offer-ends">
      {text}
    </span>
  );
}

/** What only a running offer has (its claim slot): gone when the countdown reaches 0. */
export function WhileRunning({
  endsAt,
  now,
  children,
}: {
  endsAt: string;
  now: string;
  children: React.ReactNode;
}): React.JSX.Element | null {
  const end = Date.parse(endsAt);
  const ended = useServerClock(now, (at) => at >= end);
  return ended ? (
    <p role="status" className="m-note" data-testid="offer-ended">
      This offer has ended.
    </p>
  ) : (
    <>{children}</>
  );
}
