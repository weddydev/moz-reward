import type { PortalRoute } from "./routes";

/**
 * The nav item a pathname belongs to, from the items the portal shows: `activeRoute` for the shop and admin menus,
 * without the table of every portal's routes in their initial JS (follow-up 507). Same rule: the longest item that
 * equals the path or is a parent segment of it, and a portal root (`/dashboard`, `/admin`) only itself. It knows no
 * `navParent` (only customer pages have one; `active-item.test.ts` holds both to the same answers).
 */
export function activeItem(items: readonly PortalRoute[], pathname: string): PortalRoute | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let best: PortalRoute | null = null;
  for (const r of items) {
    const root = r.path.indexOf("/", 1) < 0;
    const on = r.path === path || (!root && path.startsWith(`${r.path}/`));
    if (on && (!best || r.path.length > best.path.length)) best = r;
  }
  return best;
}
