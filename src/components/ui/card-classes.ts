import { cx } from "@/lib/cx";

/**
 * Card classes: no client code here (`Card` imports the gilded edge, a client component, ~1.8 KB gzip), so a route
 * whose cards are never gilded can draw the same card without it (P4-10 criterion 6: the Market's initial JS).
 */
export const cardClasses = (variant: "placed" | "dark" = "placed", className?: string): string =>
  cx(variant === "placed" ? "m-placed" : "m-dark", "m-card", className);
