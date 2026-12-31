import type { HoursRow } from "@/lib/open-status";
import { weekRows } from "./view";

/**
 * A shop's week, Monday first. Today is in bold, and also said ("Monday (today)"): weight alone tells a screen reader
 * nothing. `today` is the date by the shop's own calendar (YYYY-MM-DD).
 */
export function HoursList({
  hours,
  today,
  testId,
}: {
  hours: readonly HoursRow[];
  today: string;
  testId?: string;
}): React.JSX.Element {
  const todayIndex = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  return (
    <dl className="text-small grid grid-cols-[auto_1fr] gap-x-4 gap-y-1" data-testid={testId}>
      {weekRows(hours).map((row, i) => {
        const look = i === todayIndex ? "font-semibold" : "text-ink-2";
        return (
          <div key={row.day} className="contents">
            <dt className={look}>
              {row.day}
              {i === todayIndex ? <span className="sr-only"> (today)</span> : null}
            </dt>
            <dd className={look}>{row.times}</dd>
          </div>
        );
      })}
    </dl>
  );
}
