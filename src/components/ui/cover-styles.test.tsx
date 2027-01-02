// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShopPageHeader } from "@/features/shop/ShopPageHeader";
import { OfferCard } from "./OfferCard";
import { ShopCard } from "./ShopCard";

const molten = readFileSync(join(process.cwd(), "src/styles/molten.css"), "utf8");
/** The selectors of the rules that place a photo over its whole box. */
const placing = (cls: string): string[] =>
  [...molten.matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter(([, sel = "", body = ""]) => sel.includes(cls) && body.includes("object-fit: cover"))
    .flatMap(([, sel = ""]) => (sel.split("*/").pop() ?? "").split(",").map((s) => s.trim()));

/** An uploaded photo: sized variants, so `ShopImage` wraps the image in a `<picture>`. */
const UPLOADED = `https://cdn.example/covers/${"0".repeat(16)}-aw_640_1280-1280.webp`;
const DEMO = "/demo/shops/brew-cover.jpg";

const SCREENS = [
  [
    "Wallet card",
    ".m-wc-photo",
    (url: string) => (
      <ShopCard
        name="Brew"
        logoUrl={null}
        coverUrl={url}
        progress={0}
        progressLabel=""
        render={({ className, children }) => <div className={className}>{children}</div>}
      />
    ),
  ],
  [
    "shop page",
    ".m-cover-photo",
    (url: string) => (
      <ShopPageHeader name="Brew" logoUrl={null} coverUrl={url} onBack={() => undefined} />
    ),
  ],
] as const;

/** The declarations of every rule that reaches `el`. */
const styling = (el: Element): string =>
  [...molten.matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter(([, sel = ""]) =>
      (sel.split("*/").pop() ?? "")
        .split(",")
        .some((s) => /\.m-offer-photo/.test(s) && el.matches(s.trim())),
    )
    .map(([, , body = ""]) => body)
    .join("");

describe("[P5-14] a shop's cover fills its place, uploaded or not", () => {
  it.each(SCREENS)("%s: the styles reach the photo, also inside a <picture>", (_n, cls, draw) => {
    const selectors = placing(cls);
    expect(selectors.length).toBeGreaterThan(0);
    for (const url of [DEMO, UPLOADED]) {
      const { container, unmount } = render(draw(url));
      const img = container.querySelector(`img${cls}`);
      expect(img, url).not.toBeNull();
      if (url === UPLOADED) {
        // Both would be flex items of the card otherwise, and push its first line down.
        expect(img?.closest("picture")).toHaveClass("contents");
        expect(img?.closest("picture")?.querySelector("source")).toHaveClass("hidden");
      }
      expect(
        selectors.some((s) => img?.matches(s)),
        url,
      ).toBe(true);
      unmount();
    }
  });

  it.each(SCREENS)("%s: a cover that can't load gives way to the ground", (_n, cls, draw) => {
    const { container } = render(draw(DEMO));
    const img = container.querySelector(`img${cls}`);
    if (!img) throw new Error("no cover");
    fireEvent.error(img);
    expect(container.querySelector(`img${cls}`)).toBeNull();
    expect(
      container.querySelector(cls === ".m-wc-photo" ? ".m-photo-fallback" : `span${cls}`),
    ).not.toBeNull();
  });

  it("offer card: the photo is as large as its box, uploaded or not", () => {
    for (const url of [DEMO, UPLOADED]) {
      const { container, unmount } = render(
        <OfferCard imageUrl={url} title="20% off pastries" detail="" />,
      );
      const img = container.querySelector(".m-offer-photo img");
      if (!img) throw new Error("no photo");
      expect(styling(img), url).toContain("width: 100%");
      expect(styling(img), url).toContain("height: 100%");
      unmount();
    }
  });
});
