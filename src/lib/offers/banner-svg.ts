import { BANNER_CHARSET, type BannerFont, charIndex } from "./banner-charset";
import { advanceOf, type BannerLayout, layoutBanner, unitsPerEm } from "./banner-layout";
import {
  BANNER_HEIGHT,
  BANNER_WIDTH,
  bannerTemplate,
  type BannerTemplateId,
} from "./banner-templates";
import type { BannerSpec } from "./banner-spec";

/**
 * The whole banner as one SVG document (P3-04 step C): the template's art, then each character of the layout
 * drawn as its glyph outline (`banner-glyphs.json`, from the same fonts as the layout's widths). No `<text>`
 * element and no font is involved, so the image is the same on every machine, and the builder's preview can show
 * this exact SVG. Nothing the shop typed reaches the markup: characters become table lookups, the colour is the
 * template's own hex. Pure and client-safe (the glyph table is passed in: the server imports it, a browser can
 * load it lazily).
 */

export type GlyphTable = { charset: string; fonts: Record<BannerFont, string[]> };

/** A number for the markup, rounded to `places` decimals. */
const n = (v: number, places = 2): string => String(Math.round(v * 10 ** places) / 10 ** places);

const document = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${String(BANNER_WIDTH)}" height="${String(BANNER_HEIGHT)}" ` +
  `viewBox="0 0 ${String(BANNER_WIDTH)} ${String(BANNER_HEIGHT)}">${body}</svg>`;

export function bannerSvg(
  spec: BannerSpec,
  glyphs: GlyphTable,
): { svg: string; layout: BannerLayout } {
  if (glyphs.charset !== BANNER_CHARSET) throw new Error("banner glyph table is stale");
  const template = bannerTemplate(spec.template);
  const colour = template.colours.find((c) => c.id === spec.colour) ?? template.colours[0];
  if (!colour) throw new Error(`template ${template.id} has no colours`);
  const layout = layoutBanner(
    { headline: spec.headline, subtext: spec.subtext, style: spec.style, align: spec.align },
    template.zone,
    template.anchor,
  );
  const parts: string[] = [];
  for (const line of layout.lines) {
    const table = glyphs.fonts[line.font];
    const scale = n(line.size / unitsPerEm(line.font), 6);
    let pen = line.x;
    for (const ch of line.text) {
      const i = charIndex(ch);
      if (i < 0) continue;
      const d = table[i];
      if (d)
        parts.push(
          `<path transform="translate(${n(pen)} ${n(line.baseline)}) scale(${scale})" d="${d}"/>`,
        );
      pen += advanceOf(line.font, i, line.size);
    }
  }
  return { svg: document(template.art + `<g fill="${colour.hex}">${parts.join("")}</g>`), layout };
}

/** A template's art alone (the builder's template tiles; the tests' contrast and safe-area baselines). */
export const bannerArtSvg = (id: BannerTemplateId): string => document(bannerTemplate(id).art);
