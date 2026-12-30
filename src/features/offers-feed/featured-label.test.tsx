// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HappyHours } from "@/lib/loyalty/happy-hour";
import type { OfferCard } from "@/lib/offers/feed";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/offers",
}));
vi.mock("./actions", () => ({}));
vi.mock("./Saved", () => ({
  SaveButton: () => null,
  SavedOffers: ({ children }: { children: React.ReactNode }) => children,
}));
// The search and the browser are other tests' subject; here only the blocks above the feed.
vi.mock("./OffersSearch", () => ({ OffersSearch: () => null }));
vi.mock("./OffersBrowser", () => ({
  OffersBrowser: ({ highlights }: { highlights: React.ReactNode }) => highlights,
}));

const { OfferBody } = await import("./OfferBody");
const { OffersPage } = await import("./OffersPage");

const NOW = new Date("2026-12-29T12:00:00Z");
// 29 December 2026 is a Tuesday; noon in London is inside the window.
const HAPPY: HappyHours = {
  paused: false,
  notify: false,
  windows: [{ day: 2, start: "11:00", end: "13:00", percent: 200 }],
};
const card = (over: Partial<OfferCard> = {}): OfferCard => ({
  id: "o1",
  kind: "shop",
  title: "Free cookie",
  startsAt: "2026-12-28T12:00:00Z",
  endsAt: "2026-12-31T12:00:00Z",
  shopId: "s1",
  shopCode: "ABC123",
  shopName: "Brew & Bloom",
  shopLogoUrl: null,
  town: "Camden",
  distanceM: null,
  soldOut: false,
  banner: null,
  ...over,
});

describe("[IC-4] a paid place says it is an ad", () => {
  it("[IC-4] /offers: the heading, the list's name and every card, with and without a happy hour", () => {
    render(
      <OffersPage
        query={{ search: null, category: null, country: null }}
        countries={["GB"]}
        page={{ cards: [], next: null }}
        drops={[]}
        featured={[card(), card({ id: "o2", happyHours: HAPPY })]}
        savedIds={[]}
        signedIn={false}
        now={NOW}
      />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Featured shops · Ad" })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Featured shops · Ad" });
    const cards = within(list).getAllByTestId("feed-offer");
    expect(cards).toHaveLength(2);
    for (const c of cards) expect(within(c).getByText("Featured · Ad")).toBeTruthy();
    expect(within(list).getAllByTestId("happy-hour-badge")).toHaveLength(1);
  });

  it.each([null, HAPPY])("[IC-4] the offer page's label (happy hours: %o)", (happyHours) => {
    render(
      <OfferBody
        offer={{
          ...card({ happyHours }),
          description: "",
          terms: null,
          claimsPerCustomer: 1,
          stockLimit: null,
        }}
        now={NOW.toISOString()}
        shopLine="Cafe"
        claim={null}
        featured
      />,
    );
    expect(screen.getByTestId("offer-featured").textContent).toBe("Featured · Ad");
  });
});
