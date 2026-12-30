// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { watchScrolled } from "@/lib/a11y-watch";
import { PortalSwitcher } from "./PortalSwitcher";
import { SideNav } from "./SideNav";
import type { ShellProps } from "./types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/components/motion", () => ({
  TransitionLink: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  Popover: ({ label, triggerClassName }: { label: React.ReactNode; triggerClassName: string }) => (
    <button type="button" className={triggerClassName}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/motion/useLiquidPour", () => ({ useLiquidPour: () => undefined }));

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = (): void => undefined;
      disconnect = (): void => undefined;
    },
  );
});

const portals = [
  { portal: "customer", label: "Customer app", href: "/wallet" },
  { portal: "shop", label: "Shop dashboard", href: "/dashboard" },
] as const;

describe("[P5-14] the customer rail's portal switcher", () => {
  it("is a rail item whose label shows when the rail opens; the header's stays icon-only", () => {
    const { rerender } = render(
      <PortalSwitcher portals={portals} current="customer" railItemClass="rail-item" />,
    );
    const button = screen.getByRole("button", { name: "Switch portal" });
    expect(button.className).toContain("rail-item");
    expect(screen.getByText("Switch portal").className).toBe("rail-label");
    rerender(<PortalSwitcher portals={portals} current="customer" compact />);
    expect(screen.getByText("Switch portal").className).toBe("sr-only");
  });
});

describe("[P5-14] the shop and admin menu's scroll cue", () => {
  it("fades the bottom while more is below, and the top once scrolled", () => {
    const box = { scrollHeight: 900, clientHeight: 400 };
    for (const key of ["scrollHeight", "clientHeight"] as const)
      vi.spyOn(HTMLElement.prototype, key, "get").mockImplementation(() => box[key]);
    const off = watchScrolled();
    const chrome: ShellProps = {
      portal: "shop",
      signedIn: true,
      portals: [],
      shops: [],
      activeShopId: null,
      role: "owner",
      counts: {},
    };
    render(<SideNav items={[]} chrome={chrome} />);
    const list = screen.getByRole("list");
    expect(list.classList.contains("scroll-cue")).toBe(true);
    expect(list.hasAttribute("data-overflow")).toBe(true);
    expect(list.hasAttribute("data-scrolled")).toBe(false);
    list.scrollTop = 500;
    fireEvent.scroll(list);
    expect(list.hasAttribute("data-overflow")).toBe(false);
    expect(list.hasAttribute("data-scrolled")).toBe(true);
    off();
    vi.restoreAllMocks();
  });
});
