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

const CDN = "https://cdn.example/public/shops/s1/u1/";
const SET = "0123456789abcdef";
const setUrl = (list: string, w: number, ext = "webp") =>
  `${CDN}${SET}-aw_${list}-${String(w)}.${ext}`;

describe("[P5-08] ShopImage: an uploaded photo is served at the size shown (E2)", () => {
  it("[P5-08] a cover with a named set: <picture> with an AVIF source and a WebP srcset, both with its `sizes`", () => {
    const src = setUrl("640_1280_1920", 1920);
    const { container } = render(
      <ShopImage src={src} sizes="(min-width: 592px) 560px, 100vw" testId="cover" />,
    );
    const picture = container.querySelector("picture");
    expect(picture?.className).toBe("contents");
    const source = picture?.querySelector("source");
    expect(source?.getAttribute("type")).toBe("image/avif");
    expect(source?.getAttribute("srcset")).toBe(
      [640, 1280, 1920]
        .map((w) => `${setUrl("640_1280_1920", w, "avif")} ${String(w)}w`)
        .join(", "),
    );
    expect(source?.getAttribute("sizes")).toBe("(min-width: 592px) 560px, 100vw");
    const el = img(container);
    expect(el.parentElement).toBe(picture);
    expect(el.getAttribute("src")).toBe(src);
    expect(el.getAttribute("srcset")).toBe(
      [640, 1280, 1920].map((w) => `${setUrl("640_1280_1920", w)} ${String(w)}w`).join(", "),
    );
    expect(el.getAttribute("sizes")).toBe("(min-width: 592px) 560px, 100vw");
    expect(el.getAttribute("data-testid")).toBe("cover");
    expect(el.getAttribute("alt")).toBe("");
  });

  it("[P5-08] a logo with a named set: `sizes` is its box in px, so a phone fetches the 128/256 file", () => {
    const { container } = render(<ShopImage src={setUrl("128_256_512", 512)} size={44} />);
    const el = img(container);
    expect(el.getAttribute("sizes")).toBe("44px");
    expect(el.getAttribute("width")).toBe("44");
    expect(el.getAttribute("srcset")).toMatch(
      /-128\.webp 128w, .*-256\.webp 256w, .*-512\.webp 512w$/,
    );
    expect(container.querySelector("source")?.getAttribute("sizes")).toBe("44px");
  });

  it("[P5-08] an older upload (no named set) still shows as the single file it is: no picture, no srcset", () => {
    const src = `${CDN}3fa9c0d1e2b4a5f6-1920.webp`;
    const { container } = render(<ShopImage src={src} sizes="100vw" />);
    expect(container.querySelector("picture")).toBeNull();
    const el = img(container);
    expect(el.getAttribute("src")).toBe(src);
    expect(el.hasAttribute("srcset")).toBe(false);
    expect(el.hasAttribute("sizes")).toBe(false);
  });
});
