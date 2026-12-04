import { initialsOf } from "@/lib/initials";

/**
 * The fallback for a shop without a logo (DESIGN §6.4: a metal monogram coin, never bare initials on a flat
 * fill). Decorative: the shop's name is always beside it.
 */
export function ShopCoin({ name, size }: { name: string; size: number }): React.JSX.Element {
  return (
    <span
      className="m-coin"
      aria-hidden="true"
      data-testid="shop-coin"
      style={{ "--coin-size": `${String(size)}px` } as React.CSSProperties}
    >
      {initialsOf(name)}
    </span>
  );
}
