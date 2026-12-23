// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/x",
}));

const { ListingGallery } = await import("./ListingGallery");
const { SellerCardView } = await import("./ListingDetailPage");

const photo = (n: number) => ({ url: `/p${String(n)}.webp`, srcSet: "", width: 1200, height: 900 });

describe("[P5-14] a listing's parts are named for assistive tech", () => {
  it("[P5-14] each photo is a slide of the gallery, with its place in it", () => {
    render(<ListingGallery title="Oak lamp" photos={[photo(1), photo(2), photo(3)]} />);
    const gallery = screen.getByRole("group", { name: "Photos of Oak lamp" });
    const slides = within(gallery).getAllByRole("group");
    expect(slides.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Photo 1 of 3",
      "Photo 2 of 3",
      "Photo 3 of 3",
    ]);
    for (const s of slides) expect(s).toHaveAttribute("aria-roledescription", "slide");
  });

  it("[P5-14] the seller's link says everything it shows, then where it goes (WCAG 2.5.3)", () => {
    render(
      <SellerCardView
        seller={{
          code: "abc123abc123",
          name: "Leo H.",
          sellerType: "private",
          memberSince: "2026-12-01T00:00:00.000Z",
        }}
      />,
    );
    const link = screen.getByRole("link");
    expect(link).not.toHaveAttribute("aria-label");
    expect(link).toHaveAccessibleName(/^Leo H\..*Member since Dec 2026.*View profile$/);
  });
});
