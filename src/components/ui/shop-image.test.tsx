// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShopImage } from "./ShopImage";

const img = (container: HTMLElement): HTMLImageElement => {
  const el = container.querySelector("img");
  if (!el) throw new Error("no img rendered");
  return el;
};

describe("[P5-08] ShopImage: every optimised photo states the widths it is shown at (DESIGN §12)", () => {
  it("[P5-08] a cover renders the given `sizes` and a full width-descriptor srcset through the optimiser", () => {
    const { container } = render(
      <ShopImage src="/demo/shops/brew-cover.jpg" sizes="(min-width: 592px) 560px, 100vw" />,
    );
    const el = img(container);
    expect(el.getAttribute("sizes")).toBe("(min-width: 592px) 560px, 100vw");
    const srcset = el.getAttribute("srcset") ?? "";
    expect(srcset).toMatch(/\/_next\/image\?url=%2Fdemo%2Fshops%2Fbrew-cover\.jpg&w=640&q=75 640w/);
    expect(srcset).toMatch(/ 1080w/);
  });

  it("[P5-08] a logo is a fixed box: width and height set, a 1x/2x srcset, no `sizes`", () => {
    const { container } = render(<ShopImage src="/demo/shops/brew-logo.jpg" size={36} />);
    const el = img(container);
    expect(el.getAttribute("width")).toBe("36");
    expect(el.getAttribute("height")).toBe("36");
    expect(el.hasAttribute("sizes")).toBe(false);
    expect(el.getAttribute("srcset")).toMatch(/ 1x, .* 2x$/);
  });

  it("[P5-08] a cover without `sizes`, or a logo with one, does not compile", () => {
    // Type-level checks: `pnpm typecheck` fails if either line stops being an error.
    // @ts-expect-error a cover (no `size`) must say the widths it is shown at
    const cover = <ShopImage src="/demo/shops/brew-cover.jpg" />;
    // @ts-expect-error a logo's box is `size`; `sizes` belongs to covers only
    const logo = <ShopImage src="/demo/shops/brew-logo.jpg" size={36} sizes="36px" />;
    expect([cover, logo]).toHaveLength(2);
  });
});
