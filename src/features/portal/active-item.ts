import type { NavChild, PortalRoute } from "./routes";

/** `PORTAL_ROOT`'s paths (routes.ts is what this file keeps out of the browser; the test holds both together). */
const ROOTS = ["/wallet", "/dashboard", "/admin"];

/** A route's path and a pathname, segment by segment: `[id]` stands for any one segment; pages under it count too. */
function under(route: string, path: string): boolean {
  const got = path.split("/");
  return route.split("/").every((seg, i) => (seg.startsWith("[") ? got[i] : got[i] === seg));
}

/**
 * The nav item a pathname belongs to, from the items the portal shows: `activeRoute` for the menus, without the table
 * of every portal's routes in their initial JS (follow-up 507). Same rule: the longest item that equals the path or is
 * a parent segment of it, and a portal root only itself; otherwise the item a page outside
 * every item's path hangs on (`children`: a shop page → Wallet; only the customer portal has any).
 * `active-item.test.ts` holds both to the same answers.
 */
export function activeItem(
  items: readonly PortalRoute[],
  pathname: string,
  children: readonly NavChild[] = [],
): PortalRoute | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let best: PortalRoute | null = null;
  for (const r of items) {
    const on = r.path === path || (!ROOTS.includes(r.path) && path.startsWith(`${r.path}/`));
    if (on && (!best || r.path.length > best.path.length)) best = r;
  }
  if (best) return best;
  const parent = children.find((c) => under(c.path, path))?.navParent;
  return items.find((r) => r.path === parent) ?? null;
}
