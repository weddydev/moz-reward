import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GateScene } from "./GateScene";

const coin = (logoUrl: string | null): string =>
  renderToStaticMarkup(<GateScene name="Brew & Bloom" sub="Café" logoUrl={logoUrl} />);

describe("[P5-14] the Gilded Gate's coin", () => {
  it("with a logo: the initials come right after it, for the styles to show if it fails", () => {
    expect(coin("/logo.jpg")).toMatch(
      /<image class="gate-logo" href="\/logo\.jpg"[^>]*><\/image><text class="gate-initials"[^>]*>BB<\/text>/,
    );
  });

  it("without a logo: the initials alone", () => {
    const html = coin(null);
    expect(html).not.toContain("<image");
    expect(html).toMatch(/<text class="gate-initials"[^>]*>BB<\/text>/);
  });
});
