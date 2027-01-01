import { type LucideIcon, TrendingDown, TrendingUp } from "lucide-react";
import { Fragment } from "react";
import { cx } from "@/lib/cx";
import { Card } from "./Card";
import { Icon } from "./Icon";
import { Sparkline } from "./Sparkline";

/** Dashboard KPI with optional change vs previous period and a sparkline. */
export function KpiCard({
  label,
  value,
  change,
  trend,
  icon,
  gilded = false,
}: {
  label: string;
  value: string;
  /** e.g. "+12% vs last week" — always text, never colour alone. */
  change?: { text: string; direction: "up" | "down" | "flat" };
  trend?: ReadonlyArray<number>;
  /** A line icon in a champagne tile beside the label (the dashboard's KPIs, screen 15). Decorative. */
  icon?: LucideIcon;
  /** A hero-level tile (DESIGN §6.2): the Overview's key numbers carry the gilded edge. */
  gilded?: boolean;
}): React.JSX.Element {
  return (
    <Card gilded={gilded} className="flex h-full min-w-0 flex-col gap-2 p-4">
      <div className="@container">
        <div className="flex min-w-0 items-center gap-3">
          {icon ? (
            // Phones put two KPIs side by side: the tile would squeeze the label to three lines, so it shows from sm,
            // and only in a card with room for a long word beside it ("Applications" was cut in two, P5-14).
            <span className="bg-champagne text-gold-deep hidden size-9 shrink-0 place-items-center rounded-full sm:@[8.5rem]:grid">
              <Icon icon={icon} size={18} />
            </span>
          ) : null}
          {/* Two lines tall whatever the label (centred when it's one): the values of one row stay level when a
              neighbour's label wraps ("Rewards redeemed"; P2-A close design review). */}
          <p className="text-small text-ink-2 flex min-h-[3em] min-w-0 items-center [overflow-wrap:anywhere]">
            {label}
          </p>
        </div>
      </div>
      {/* A long value (e.g. £1,234,567.89 in a two-column grid at 320px) wraps instead of overflowing, but
          only after a thousands separator: a number is never split inside a digit group. */}
      {/* `@container`: the value and sparkline sit side by side only when the card is wide enough for both, so the
          cards of one row lay out alike ("2" and "200" both put the sparkline under the value at 390 px). The
          note sits at the card's foot (mt-auto), so a two-line note doesn't lift its card's value. */}
      <div className="@container flex flex-1 flex-col gap-2">
        <div className="flex flex-col items-start gap-2 @[11rem]:flex-row @[11rem]:items-end @[11rem]:justify-between @[11rem]:gap-x-3">
          <p className="text-h1 tabular min-w-0 [word-break:keep-all]">
            {breakAfterSeparators(value)}
          </p>
          {trend && trend.length > 1 ? <Sparkline values={trend} /> : null}
        </div>
        {change ? (
          <p
            className={cx(
              "text-caption mt-auto flex items-center gap-1 font-semibold",
              change.direction === "down"
                ? "text-danger"
                : change.direction === "up"
                  ? "text-success"
                  : "text-ink-2",
            )}
          >
            {change.direction === "up" ? (
              <TrendingUp aria-hidden="true" size={14} strokeWidth={1.5} />
            ) : null}
            {change.direction === "down" ? (
              <TrendingDown aria-hidden="true" size={14} strokeWidth={1.5} />
            ) : null}
            {change.text}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * "£1,234,567.89" → "£1," <wbr> "234," <wbr> "567.89": the only places the value may wrap. A currency code's no-break
 * space ("SAR 1,290.00", DI-03) is one more: at 320 px "SAR 90.00" is wider than a two-column card.
 */
function breakAfterSeparators(value: string): React.ReactNode {
  const code = /^[A-Z]{3}\u00a0/.exec(value)?.[0];
  if (code)
    return (
      <>
        {code}
        <wbr />
        {breakAfterSeparators(value.slice(code.length))}
      </>
    );
  const parts = value.split(",");
  if (parts.length === 1) return value;
  return parts.map((part, i) => (
    // Index keys are stable here: the parts of one string, in order.

    <Fragment key={i}>
      {part}
      {i < parts.length - 1 ? (
        <>
          ,<wbr />
        </>
      ) : null}
    </Fragment>
  ));
}
