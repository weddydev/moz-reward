// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ nearMeAction: vi.fn(), moreOffersAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/offers",
}));

const { OffersBrowser } = await import("./OffersBrowser");
const { SavedOffers } = await import("./Saved");

afterEach(() => {
  vi.restoreAllMocks();
});

/** Opens Near me on a device `offset` minutes behind UTC, with no location to give. */
function refuse(offset: number): HTMLElement {
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset);
  render(
    <SavedOffers signedIn={false} initial={[]}>
      <OffersBrowser
        page={{ cards: [], next: null }}
        eager={false}
        query={{ search: null, category: null }}
        now="2026-12-24T10:00:00.000Z"
        search={null}
        categories={null}
        highlights={null}
      />
    </SavedOffers>,
  );
  fireEvent.click(screen.getByRole("radio", { name: /Near me/ }));
  return screen.getByTestId("near-postcode");
}

describe("[P5-14] near me without a location", () => {
  it.each([0, -60])("[P5-14] on a UK clock (%i) it asks for a postcode, as before", (offset) => {
    expect(refuse(offset)).toHaveTextContent(
      "We couldn't get your location. Enter a postcode instead.",
    );
    expect(screen.getByLabelText("Postcode")).toBeVisible();
  });

  it.each([-180, -330, -300])(
    "[P5-14] elsewhere (%i) it says the postcode is a UK one",
    (offset) => {
      expect(refuse(offset)).toHaveTextContent(
        /Allow it in your browser .* or enter a UK postcode\./,
      );
      expect(screen.getByLabelText("UK postcode")).toBeVisible();
    },
  );
});
