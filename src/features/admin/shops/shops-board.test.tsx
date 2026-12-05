// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShopsBoard, type ShopRowView } from "./ShopsBoard";

const ROWS: ShopRowView[] = [
  {
    id: "0b5f6c1e-6a4e-4c39-9a51-6f1f2b0e7c11",
    name: "Brew & Bloom",
    legalName: null,
    shopCode: "BREW01",
    category: "cafe",
    place: "Manchester · M4",
    status: "active",
  },
];
const FORM = { status: "", plan: "", region: "", category: "", q: "" };

const board = (rows = ROWS, form = FORM): React.JSX.Element => (
  <ShopsBoard
    form={form}
    categories={["cafe", "nail-bar"]}
    canFilterPlan
    rows={rows}
    nextHref="/admin/shops?after=x"
    firstHref="/admin/shops"
    paged
  />
);

/** jsdom has no matchMedia; `desktop` answers the board's DESKTOP_QUERY. */
const media = (desktop: boolean): void => {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: desktop && query.includes("min-width"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("[P2-12] admin Shops list reads categories as labels (DESIGN §14, design review D5)", () => {
  it("[P2-12] phone cards show 'Café', never the stored key 'cafe'", () => {
    media(false);
    render(board());
    const card = screen.getByTestId("shop-row");
    expect(card.textContent).toContain("Café");
    expect(card.textContent).not.toMatch(/\bcafe\b/);
  });

  it("[P2-12] the desktop table's Category column shows the label", () => {
    media(true);
    render(board());
    const row = screen.getByTestId("shop-row");
    expect(within(row).getByText("Café")).toBeTruthy();
    expect(row.textContent).not.toMatch(/\bcafe\b/);
  });

  it("[P2-12] the Category filter options show labels and keep the stored key as the value", () => {
    media(false);
    render(board());
    const select = screen.getByTestId("shops-category");
    const options = Array.from(select.querySelectorAll("option")).map((o) => [o.value, o.text]);
    expect(options).toContainEqual(["cafe", "Café"]);
    expect(options).toContainEqual(["nail-bar", "Nail bar"]);
  });
});

describe("[P2-12] admin Shops links are 44px touch targets with a visible affordance at rest (DESIGN §13, D4)", () => {
  it("[P2-12] the pager links and Clear filters carry hit-44 and an underline at rest", () => {
    media(false);
    const { unmount } = render(board());
    for (const link of [screen.getByText("Back to the start"), screen.getByTestId("shops-next")]) {
      expect(link.className).toMatch(/\bhit-44\b/);
      expect(link.className).toMatch(/(^|\s)underline(\s|$)/);
    }
    unmount();
    render(board([], { ...FORM, q: "nothing" }));
    const clear = screen.getByTestId("shops-clear");
    expect(clear.className).toMatch(/\bhit-44\b/);
    expect(clear.className).toMatch(/(^|\s)underline(\s|$)/);
  });
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
