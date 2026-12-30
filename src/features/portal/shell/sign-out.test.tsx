// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CustomerDock } from "./CustomerDock";
import { SideNav } from "./SideNav";
import { StaffDock } from "./StaffDock";
import type { ShellProps } from "./types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/components/motion", () => ({
  TransitionLink: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/motion/useLiquidPour", () => ({ useLiquidPour: () => undefined }));
vi.mock("@/components/ui/BottomSheet", () => ({
  BottomSheet: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div role="dialog">{children}</div> : null,
}));

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});

/** One portal only: the portal switcher is hidden then, so sign-out must not depend on it. */
const chrome = (portal: "shop" | "admin" | "customer", role: string | null): ShellProps => ({
  portal,
  signedIn: true,
  portals: [],
  shops: [],
  activeShopId: null,
  role,
  counts: {},
});

describe("[P5-14] sign out from the shop and admin menus (H-142)", () => {
  for (const [portal, role] of [
    ["shop", "staff"],
    ["shop", "owner"],
    ["admin", "owner"],
  ] as const) {
    it(`[P5-14] ${portal} ${role}: the desktop sidebar has Sign out`, () => {
      render(<SideNav items={[]} chrome={chrome(portal, role)} />);
      expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    });

    it(`[P5-14] ${portal} ${role}: the phone's More sheet has Sign out`, () => {
      render(<StaffDock items={[]} chrome={chrome(portal, role)} />);
      expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /More/ }));
      const sheet = screen.getByRole("dialog");
      expect(within(sheet).getByRole("button", { name: "Sign out" })).toBeTruthy();
    });
  }

  it("[P5-14] the customer's dock has no staff Sign out", () => {
    render(<CustomerDock items={[]} chrome={chrome("customer", null)} />);
    expect(screen.queryByRole("button", { name: /More|Sign out/ })).toBeNull();
  });
});
