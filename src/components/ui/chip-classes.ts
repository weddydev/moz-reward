import { cx } from "@/lib/cx";

/** Chip classes: no client code here, so server components can style links as chips. */
export const chipClasses = (selected: boolean): string =>
  cx(
    "pressable hit-44 rounded-pill text-small inline-flex h-10 shrink-0 items-center gap-1.5 border px-4 font-semibold whitespace-nowrap",
    selected ? "border-gold bg-champagne text-ink" : "border-line bg-surface text-ink-2",
  );
