"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "@/lib/cx";
import { reducedMotionNow } from "@/lib/motion/anim";
import { useHydrated } from "@/lib/use-hydrated";
import { chipClasses } from "./chip-classes";

/**
 * Selectable chip (toggle button). Use in a <ChipGroup> with a label for screen readers.
 * 40px tall, 44px hit area; a long name ends in an ellipsis (the whole name stays its accessible name); disabled until hydrated so an early press is never lost (C-20).
 */
export function Chip({
  selected,
  onToggle,
  children,
  icon,
  disabled = false,
}: {
  selected: boolean;
  onToggle: () => void;
  children: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}): React.JSX.Element {
  const hydrated = useHydrated();
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled || !hydrated}
      onClick={onToggle}
      className={cx(
        chipClasses(selected),
        "max-w-full",
        disabled && "cursor-not-allowed opacity-55",
      )}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

/** A row that scrolls inside itself (`wrap={false}`) opens on its selected chip, and follows the selection. */
export function ChipGroup({
  label,
  children,
  wrap = true,
}: {
  label: string;
  children: ReactNode;
  wrap?: boolean;
}): React.JSX.Element {
  const row = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  useEffect(() => {
    const el = row.current;
    const chip = wrap ? null : el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !chip) return;
    const box = el.getBoundingClientRect();
    const at = chip.getBoundingClientRect();
    if (at.left < box.left || at.right > box.right)
      // The row alone moves, never the page under it.
      el.scrollTo({
        left: el.scrollLeft + at.left - box.left - (box.width - at.width) / 2,
        behavior: placed.current && !reducedMotionNow() ? "smooth" : "instant",
      });
    placed.current = true;
  });
  return (
    <div
      ref={row}
      role="group"
      aria-label={label}
      className={cx(
        "flex gap-2",
        // Not wrapping: scrolls inside itself; py keeps the 44px hit areas inside the scroll box.
        wrap
          ? "flex-wrap"
          : "[scrollbar-width:none] overflow-x-auto overscroll-x-contain py-0.5 *:max-w-[min(100%,15rem)]",
      )}
    >
      {children}
    </div>
  );
}
