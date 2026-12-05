import { barHeights } from "@/features/dashboard/chart";
import { cx } from "@/lib/cx";
import { type ChartPoint, dayMonth, fmt, linePoints, longDay, niceMax, tickIndexes } from "./view";

/**
 * The Analytics charts (P2-07, DESIGN §6 charts): server components with no chart library and no JavaScript, as
 * the Overview's weekly chart (DECISIONS 28 Nov "P2-01 dashboard KPIs"): HTML bars and axis text stay crisp at
 * every width, and a line is a `non-scaling-stroke` SVG inside an HTML frame. Each bar and point carries its day's
 * value as a `title` (pointer hover); the drawing is hidden from assistive tech and a screen-reader table carries
 * every number. 7 days label each day; 30 and 90 label about six.
 */

/** Where an axis label sits: under its day's centre; the first and last align to the chart's edges. */
/**
 * An inline transform, not Tailwind's `-translate-x-*`: those register `--tw-translate-*` custom properties that
 * every element then carries (check:bundle, KNOWN_ISSUES KI-42).
 */
function tickPlace(i: number, n: number): { transform: string; left: string } {
  if (n <= 1) return { transform: "translateX(-50%)", left: "50%" };
  if (i === 0) return { transform: "none", left: "0%" };
  if (i === n - 1) return { transform: "translateX(-100%)", left: "100%" };
  return { transform: "translateX(-50%)", left: `${(((i + 0.5) / n) * 100).toFixed(2)}%` };
}

/** Axis labels on phones and in half-width charts; wider charts label about six days. */
const FEW_TICKS = 4;
const MANY_TICKS = 6;

function TickRow({
  points,
  max,
  className,
}: {
  points: readonly ChartPoint[];
  max: number;
  className: string;
}): React.JSX.Element {
  return (
    <div aria-hidden="true" className={cx("relative mt-2 h-5", className)}>
      {tickIndexes(points.length, max).map((i) => {
        const p = points[i];
        if (!p) return null;
        const place = tickPlace(i, points.length);
        return (
          <span
            key={p.date}
            className="text-caption text-ink-2 absolute top-0 whitespace-nowrap"
            style={{ left: place.left, transform: place.transform }}
          >
            {dayMonth(p.date)}
          </span>
        );
      })}
    </div>
  );
}

/** Four labels on phones (and always in a `compact` half-width chart), about six from `sm`. */
function Axis({
  points,
  compact = false,
}: {
  points: readonly ChartPoint[];
  compact?: boolean;
}): React.JSX.Element {
  if (compact) return <TickRow points={points} max={FEW_TICKS} className="" />;
  return (
    <>
      <TickRow points={points} max={FEW_TICKS} className="sm:hidden" />
      <TickRow points={points} max={MANY_TICKS} className="hidden sm:block" />
    </>
  );
}

function ReaderTable({
  caption,
  column,
  points,
  format = fmt,
}: {
  caption: string;
  column: string;
  points: readonly ChartPoint[];
  format?: (n: number) => string;
}): React.JSX.Element {
  // The 1px box is a div around the table: a table sizes to its content whatever its width, so `sr-only` on the
  // table itself left a ~314px box that widened the page at 320 (P2-15 Overview, CI 47474862246).
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">{column}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <th scope="row">{longDay(p.date)}</th>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Daily bars from a zero baseline; a negative day (more reversed than issued) draws no bar, its title says so. */
export function DayBars({
  points,
  caption,
  column,
  tone = "gold",
  compact = false,
  testId,
}: {
  points: readonly ChartPoint[];
  caption: string;
  column: string;
  tone?: "gold" | "dark";
  /** Half-width (two charts side by side): fewer axis labels. */
  compact?: boolean;
  testId: string;
}): React.JSX.Element {
  // Nothing happened in the period (e.g. no rewards redeemed yet): one line, not a tall empty plot (DESIGN §6
  // "Empty state"), and no table of zero rows for a screen reader to read out after it (P2-16); the line names the
  // chart for a screen reader.
  if (points.every((p) => p.value === 0))
    return (
      <figure
        className="m-0 flex min-w-0 flex-col"
        data-testid={testId}
        data-days={points.length}
        data-empty=""
      >
        <p className="text-body text-ink-2 py-3">
          <span className="sr-only">{`${caption}: `}</span>
          {`None in these ${String(points.length)} days.`}
        </p>
      </figure>
    );
  const top = niceMax(points.map((p) => p.value));
  const heights = barHeights(points.map((p) => (top > 0 ? (p.value / top) * 100 : 0)));
  const dense = points.length > 31;
  return (
    <figure className="m-0 flex min-w-0 flex-col" data-testid={testId} data-days={points.length}>
      <div aria-hidden="true" className="text-caption text-ink-2 tabular mb-1 flex justify-between">
        <span>{fmt(top)}</span>
      </div>
      <div
        aria-hidden="true"
        className={cx(
          "border-line flex h-36 items-end border-b sm:h-44",
          dense ? "gap-px" : points.length > 7 ? "gap-0.5 sm:gap-1" : "gap-2 sm:gap-3",
        )}
      >
        {points.map((p, i) => (
          <div
            key={p.date}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
            title={p.title}
            data-bar={p.date}
            data-value={p.value}
          >
            <span
              className={cx(
                "w-full",
                dense ? "rounded-t-[2px]" : "rounded-t-md",
                tone === "dark" ? "bg-gold-deep" : "from-gold-light to-gold bg-gradient-to-b",
              )}
              style={{ height: `${String(heights[i] ?? 0)}%` }}
            />
          </div>
        ))}
      </div>
      <Axis points={points} compact={compact} />
      <ReaderTable caption={caption} column={column} points={points} />
    </figure>
  );
}

/** A daily line (repeat rate %, members): `max` fixes the scale (100 for a percentage), else a readable top. */
export function DayLine({
  points,
  caption,
  column,
  max,
  unit = "",
  testId,
}: {
  points: readonly ChartPoint[];
  caption: string;
  column: string;
  max?: number;
  unit?: string;
  testId: string;
}): React.JSX.Element {
  const values = points.map((p) => p.value);
  const top = max ?? niceMax(values);
  const line = linePoints(values, top);
  return (
    <figure className="m-0 flex min-w-0 flex-col" data-testid={testId} data-days={points.length}>
      <div aria-hidden="true" className="text-caption text-ink-2 tabular mb-1">
        {fmt(top)}
        {unit}
      </div>
      <div aria-hidden="true" className="border-line relative h-36 border-b sm:h-44">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
          fill="none"
        >
          {line ? (
            <>
              <polygon points={`0,100 ${line} 100,100`} className="fill-gold/15" />
              <polyline
                points={line}
                className="stroke-gold-deep"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </>
          ) : null}
        </svg>
        <div className="absolute inset-0 flex">
          {points.map((p) => (
            <span
              key={p.date}
              className="h-full min-w-0 flex-1"
              title={p.title}
              data-point={p.date}
              data-value={p.value}
            />
          ))}
        </div>
      </div>
      <Axis points={points} />
      <ReaderTable
        caption={caption}
        column={column}
        points={points}
        format={(n) => `${fmt(n)}${unit}`}
      />
    </figure>
  );
}
