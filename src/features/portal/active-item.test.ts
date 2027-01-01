import { describe, expect, it } from "vitest";
import { activeItem } from "./active-item";
import { ADMIN_ROUTES, PORTAL_ROUTES, SHOP_ROUTES, activeRoute, navFor } from "./routes";

const ID = "3f2a";
/** Every route's path, a page under it, the same with a trailing slash, and paths no route has. */
const PATHS = [
  ...PORTAL_ROUTES.map((r) => r.path.replace(/\[[a-z]+\]/g, ID)).flatMap((p) => [
    p,
    `${p}/`,
    `${p}/${ID}`,
    `${p}x`,
  ]),
  "/",
  "/dashboard/nowhere",
  "/admin/nowhere",
];

describe("[P5-14] activeItem: activeRoute for the shop and admin menus, without the route table", () => {
  for (const [portal, roles] of [
    ["shop", ["owner", "staff"]],
    ["admin", ["owner", "support", "moderator", "finance"]],
  ] as const)
    for (const role of roles)
      it(`${portal} ${role}: the same current item on every path`, () => {
        const items = navFor(portal, role);
        expect(items.length).toBeGreaterThan(3);
        const differ = PATHS.flatMap((p) => {
          // A page the role's menu doesn't list marks nothing there, whichever route it belongs to.
          const route = activeRoute(p)?.path ?? null;
          const want = items.some((r) => r.path === route) ? route : null;
          const got = activeItem(items, p)?.path ?? null;
          return got === want ? [] : [{ p, got, want }];
        });
        expect(differ).toEqual([]);
        // And it does find them: every item is current on its own page.
        for (const r of items) expect(activeItem(items, r.path)?.path).toBe(r.path);
      });

  it("only customer pages have a navParent (activeItem knows none)", () => {
    expect([...SHOP_ROUTES, ...ADMIN_ROUTES].filter((r) => r.navParent)).toEqual([]);
  });
});
