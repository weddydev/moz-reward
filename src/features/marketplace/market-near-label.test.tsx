// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ nearListingsAction: vi.fn(), moreListingsAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market",
}));

const { MarketBrowser } = await import("./MarketBrowser");

afterEach(() => {
  vi.restoreAllMocks();
});

/** Opens Near me on a device `offset` minutes behind UTC. */
function openNear(offset: number): void {
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset);
  render(
    <MarketBrowser
      page={{ cards: [], next: null }}
      query={{ search: null, category: null }}
      now={0}
    />,
  );
  fireEvent.click(screen.getByRole("radio", { name: /Near me/ }));
}

describe("[P5-14] the Market's near me box", () => {
  it.each([0, -60])("on a UK clock (%i) it asks for your postcode district", (offset) => {
    openNear(offset);
    expect(screen.getByLabelText("Your postcode district")).toBeVisible();
  });

  it.each([-180, -330, -300])("elsewhere (%i) it says the district is a UK one", (offset) => {
    openNear(offset);
    expect(screen.getByLabelText("UK postcode district")).toBeVisible();
    expect(screen.queryByLabelText("Your postcode district")).toBeNull();
  });
});
