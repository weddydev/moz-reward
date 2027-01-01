// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShopSocialLinks } from "./ShopSocialLinks";

const remove = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ removeShopSocialLinkAction: remove }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/ui/Toast", () => ({ toast }));

const REASON = "The website isn't this shop's own.";
const LINKS = {
  website: "https://not-the-cafe.example/",
  instagram: "https://www.instagram.com/brewandbloom",
};

const show = (canRemove = true) =>
  render(
    <ShopSocialLinks shopId="s1" shopName="Brew & Bloom" links={LINKS} canRemove={canRemove} />,
  );
const fillReason = async (): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name: "Remove Website link" }));
  fireEvent.change(await screen.findByTestId("social-remove-reason"), {
    target: { value: REASON },
  });
  fireEvent.click(screen.getByTestId("social-remove-confirm"));
};

beforeEach(() => {
  // jsdom has no <dialog> modal API and no matchMedia (as in ../network-errors.test.tsx).
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("[P5-14] a shop's social links on its admin page", () => {
  it("shows each link in full, in the networks' order, opening apart from the admin site", () => {
    show();
    const rows = screen.getAllByTestId("shop-social-row");
    expect(rows.map((r) => r.getAttribute("data-network"))).toEqual(["instagram", "website"]);
    const link = within(rows[1] as HTMLElement).getByRole("link");
    expect(link).toHaveAttribute("href", LINKS.website);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(link).toHaveTextContent("https://not-the-cafe.example/ (opens in a new tab)");
  });

  it("an archived shop's links have no Remove", () => {
    show(false);
    expect(screen.getAllByTestId("shop-social-row")).toHaveLength(2);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("removes the named link with the reason, then reloads the page", async () => {
    remove.mockResolvedValue({ ok: true, data: { removed: "website" } });
    show();
    await fillReason();
    await waitFor(() => {
      expect(refresh).toHaveBeenCalledOnce();
    });
    expect(remove).toHaveBeenCalledWith({
      shopId: "s1",
      network: "website",
      link: "https://not-the-cafe.example/",
      reason: REASON,
    });
    expect(toast).toHaveBeenCalledWith("Website link removed", "success");
  });

  it("a refusal stays in the dialog with what was typed", async () => {
    remove.mockResolvedValue({ ok: false, error: { code: "CONFLICT", message: "Changed." } });
    show();
    await fillReason();
    expect(await screen.findByText("Changed.")).toBeInTheDocument();
    expect(screen.getByTestId("social-remove-reason")).toHaveValue(REASON);
    expect(refresh).not.toHaveBeenCalled();
  });
});
