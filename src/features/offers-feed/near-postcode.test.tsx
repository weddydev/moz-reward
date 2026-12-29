// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";

vi.mock("./actions", () => ({ nearMeAction: vi.fn(), moreOffersAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/offers",
}));

const { nearMeAction } = await import("./actions");
const { OffersBrowser } = await import("./OffersBrowser");
const { SavedOffers } = await import("./Saved");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Opens Near me on a device `offset` minutes behind UTC, with no location to give. */
function refuse(offset: number, country: CountryCode | null = null): void {
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(offset);
  render(
    <SavedOffers signedIn={false} initial={[]}>
      <OffersBrowser
        page={{ cards: [], next: null }}
        eager={false}
        query={{ search: null, category: null, country }}
        now="2026-12-24T10:00:00.000Z"
        search={null}
        categories={null}
        highlights={null}
      />
    </SavedOffers>,
  );
  fireEvent.click(screen.getByRole("radio", { name: /Near me/ }));
}

describe("[P5-14] near me without a location", () => {
  it.each([0, -60])("[P5-14] on a UK clock (%i) it asks for a postcode, as before", (offset) => {
    refuse(offset);
    expect(screen.getByTestId("near-postcode")).toHaveTextContent(
      "We couldn't get your location. Enter a postcode instead.",
    );
    expect(screen.getByLabelText("Postcode")).toBeVisible();
  });

  it.each([-180, -330, -300])(
    "[P5-14] elsewhere (%i) it says the postcode is a UK one",
    (offset) => {
      refuse(offset);
      expect(screen.getByTestId("near-postcode")).toHaveTextContent(
        /Allow it in your browser .* or enter a UK postcode\./,
      );
      expect(screen.getByLabelText("UK postcode")).toBeVisible();
    },
  );
});

describe("[IC-2] near me by country", () => {
  it("[IC-2] on the UK's page it still asks for a postcode while other countries are on", () => {
    refuse(0, "GB");
    expect(screen.getByLabelText("Postcode")).toBeVisible();
  });

  it("[IC-2] outside the UK there is no postcode box: it asks for the location, and Try again uses it", async () => {
    refuse(-180, "SA");
    expect(screen.getByTestId("near-location")).toHaveTextContent(
      "Allow your location in your browser to see offers near you.",
    );
    expect(screen.queryByTestId("near-postcode")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    vi.mocked(nearMeAction).mockResolvedValue({
      ok: true,
      data: {
        kind: "found",
        centre: { lat: 24.714, lng: 46.675 },
        cards: [],
        next: null,
        savedIds: [],
      },
    });
    vi.stubGlobal("navigator", {
      geolocation: {
        getCurrentPosition: (ok: PositionCallback) => {
          ok({ coords: { latitude: 24.713_61, longitude: 46.675_32 } } as GeolocationPosition);
        },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No offers within 5 km")).toBeVisible();
    expect(screen.queryByTestId("near-location")).toBeNull();
    expect(nearMeAction).toHaveBeenCalledWith({
      search: null,
      category: null,
      country: "SA",
      after: null,
      from: { lat: 24.714, lng: 46.675 },
    });
  });
});
