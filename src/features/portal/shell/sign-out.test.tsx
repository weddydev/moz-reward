// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { StaffShell } from "../StaffShell";
import { CustomerDock } from "./CustomerDock";
import { SideNav } from "./SideNav";
import { StaffDock } from "./StaffDock";
import type { ShellProps } from "./types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
const endSession = vi.hoisted(() => vi.fn(() => Promise.resolve("refused")));
vi.mock("@/lib/auth-sign-out", () => ({ endSession }));
vi.mock("@/features/admin/shops/view-as-actions", () => ({ exitViewAsAction: vi.fn() }));
vi.mock("@/features/pwa/UpdateHost", () => ({ UpdateHost: () => null }));
vi.mock("./StaffHeader", () => ({ StaffHeader: () => null }));
vi.mock("@/components/motion", () => ({
  RouteTransition: ({ children }: { children: React.ReactNode }) => <>{children}</>,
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
    render(<CustomerDock items={[]} navChildren={[]} chrome={chrome("customer", null)} />);
    expect(screen.queryByRole("button", { name: /More|Sign out/ })).toBeNull();
  });

  // H-142's security review: a view as shop turns off every control in the page, never the way out of the account.
  // What the server then does with the view: tests/integration/view-as.test.ts ("ends the view as signed_out").
  it("[P5-14] while an admin views a shop, the page's controls are off and both menus' Sign out works", async () => {
    render(
      <StaffShell
        nav={[]}
        chrome={{
          ...chrome("shop", "owner"),
          viewAs: { shopName: "Brew & Bloom Café", endsAt: "2027-01-02T10:30:00.000Z" },
        }}
      >
        <button type="button">Save</button>
      </StaffShell>,
    );
    expect(screen.getByRole("button", { name: "Save" }).matches(":disabled")).toBe(true);
    const press = async (signOut: HTMLElement, times: number): Promise<void> => {
      expect(signOut.closest("fieldset")).toBeNull();
      expect(signOut.matches(":disabled")).toBe(false);
      fireEvent.click(signOut);
      await waitFor(() => {
        expect(endSession).toHaveBeenCalledTimes(times);
      });
    };
    await press(screen.getByRole("button", { name: "Sign out" }), 1);
    fireEvent.click(screen.getByRole("button", { name: /More/ }));
    await press(within(screen.getByRole("dialog")).getByRole("button", { name: "Sign out" }), 2);
  });
});
