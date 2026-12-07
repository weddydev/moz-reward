import { cx } from "@/lib/cx";
import type { ReactNode } from "react";

export type BadgeTone =
  | "open"
  | "closed"
  | "happy-hour"
  | "featured"
  | "private"
  | "business"
  | "neutral"
  | "warning"
  | "danger";

const TONE: Record<BadgeTone, string> = {
  open: "bg-success-tint text-success",
  closed: "bg-surface-2 text-ink-2",
  "happy-hour": "bg-champagne text-ink",
  featured: "bg-ink text-surface",
  private: "bg-surface-2 text-ink",
  business: "bg-champagne text-ink",
  neutral: "bg-surface-2 text-ink-2",
  warning: "bg-warning-tint text-ink",
  danger: "bg-danger text-on-danger",
};

export function Badge({
  tone = "neutral",
  icon,
  children,
  className,
  id,
  "data-testid": testId,
}: {
  tone?: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
  /** For `aria-describedby` on a control whose label is fixed (P3-09 happy hour on a card link). */
  id?: string | undefined;
  "data-testid"?: string;
}): React.JSX.Element {
  return (
    <span
      id={id}
      data-testid={testId}
      className={cx(
        "rounded-pill text-caption inline-flex h-6 items-center gap-1 px-2.5 font-semibold whitespace-nowrap",
        TONE[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
