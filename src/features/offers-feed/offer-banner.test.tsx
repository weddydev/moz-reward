// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfferBanner } from "./OfferBanner";

const offer = {
  shopName: "Brew Lab",
  banner: {
    url: "https://cdn.example/offer-1280.webp",
    srcSet: "https://cdn.example/offer-640.webp 640w",
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[P5-14] an offer's photo that can't load gives way to the shop's coin", () => {
  it("shows the photo, and the no-photo look once it fails", () => {
    const { container } = render(<OfferBanner offer={offer} sizes="100vw" />);
    const img = container.querySelector("img");
    if (!img) throw new Error("no photo");
    expect(container.querySelector(".m-offer-nophoto")).toBeNull();
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".m-offer-nophoto .m-coin")).toHaveTextContent("BL");
  });

  it("catches a photo that failed before hydration", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
    const { container } = render(<OfferBanner offer={offer} sizes="100vw" eager />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".m-offer-nophoto")).not.toBeNull();
  });

  it("loads as before: lazy by default, eager and high priority on the first screen", () => {
    const { container, rerender } = render(<OfferBanner offer={offer} sizes="50vw" />);
    const img = (): HTMLImageElement | null => container.querySelector("img");
    expect(img()).toHaveAttribute("loading", "lazy");
    expect(img()).not.toHaveAttribute("fetchpriority");
    expect(img()).toHaveAttribute("srcset", offer.banner.srcSet);
    expect(img()).toHaveAttribute("sizes", "50vw");
    expect(img()).toHaveAttribute("alt", "");
    rerender(<OfferBanner offer={offer} sizes="50vw" eager />);
    expect(img()).toHaveAttribute("loading", "eager");
    expect(img()).toHaveAttribute("fetchpriority", "high");
    rerender(<OfferBanner offer={offer} sizes="50vw" eager priority={false} />);
    expect(img()).not.toHaveAttribute("fetchpriority");
  });
});
