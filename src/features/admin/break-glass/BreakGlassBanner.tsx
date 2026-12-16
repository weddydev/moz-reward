import { BREAK_GLASS_SESSION_MAX_MS } from "@/lib/break-glass";
import { formatTime } from "@/lib/format-date";

/**
 * P5-07 (plan row 7, Q7): on every admin page while the sealed break-glass owner is signed in. Says what the session
 * is, that the developers were alerted, and when it ends (30 min after sign-in, UK time).
 */
export function BreakGlassBanner({
  sessionCreatedAt,
}: {
  sessionCreatedAt: Date;
}): React.JSX.Element {
  const endsAt = new Date(sessionCreatedAt.getTime() + BREAK_GLASS_SESSION_MAX_MS);
  return (
    <div
      role="status"
      data-testid="break-glass-banner"
      className="border-line bg-surface-2 text-body border-b px-4 py-2"
    >
      <p className="min-w-0">
        <strong className="font-semibold">Break-glass session.</strong> The developers were alerted
        when you signed in. This session ends at{" "}
        <time dateTime={endsAt.toISOString()}>{formatTime(endsAt)}</time>.
      </p>
    </div>
  );
}
