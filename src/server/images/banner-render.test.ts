import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import GLYPHS from "@/lib/offers/banner-glyphs.json";
import { BANNER_SPEC, type BannerSpec } from "@/lib/offers/banner-spec";
import { bannerSvg } from "@/lib/offers/banner-svg";
import {
  BANNER_HEIGHT,
  BANNER_SAFE,
  BANNER_TEMPLATES,
  BANNER_WIDTH,
  type BannerTemplateId,
  type Rect,
} from "@/lib/offers/banner-templates";
import { BannerRenderFailed, renderBannerPngs, splitFrames } from "./banner-render";

/**
 * P3-04 step C: the banner renderer's real process (tsx child, libvips' SVG loader alone), one batch for the
 * suite. Checks: PNG 1600 × 900; nothing drawn outside the safe area (every pixel there equals the bare art);
 * every drawn pixel inside the layout's box (the worker draws exactly where the shared layout — and so the
 * preview — says); each template colour ≥ 4.5:1 against every pixel of its zone.
 */

type Raw = { data: Buffer; width: number; height: number; channels: number };
const raw = async (png: Buffer): Promise<Raw> => {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
};

const lin = (c: number): number => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const lum = (r: number, g: number, b: number): number =>
  0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const hexLum = (hex: string): number =>
  lum(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));
const contrast = (a: number, b: number): number =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

const LONG: Omit<BannerSpec, "template" | "colour" | "style" | "align"> = {
  headline: "W".repeat(60),
  subtext: "Wm ".repeat(100).slice(0, 300),
};

const cases: { template: BannerTemplateId; spec: BannerSpec }[] = BANNER_TEMPLATES.flatMap((t) =>
  (["display", "headline"] as const).map((style, i) => ({
    template: t.id,
    spec: BANNER_SPEC.parse({
      ...LONG,
      template: t.id,
      style,
      align: i === 0 ? "left" : "right",
      colour: t.colours[i]?.id,
    }),
  })),
);

let arts = new Map<BannerTemplateId, Raw>();
let banners: Raw[] = [];
let pngs: Buffer[] = [];

beforeAll(async () => {
  pngs = await renderBannerPngs({
    renders: [
      ...BANNER_TEMPLATES.map((t) => ({ kind: "art" as const, template: t.id })),
      ...cases.map((c) => ({ kind: "banner" as const, spec: c.spec })),
    ],
  });
  const decoded = await Promise.all(pngs.map(raw));
  arts = new Map(BANNER_TEMPLATES.map((t, i) => [t.id, decoded[i] as Raw]));
  banners = decoded.slice(BANNER_TEMPLATES.length);
}, 60_000);

/** The pixels where `a` and `b` differ, as their bounding rectangle (null: identical). */
function diffBox(a: Raw, b: Raw): Rect | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * a.channels;
      if (
        a.data[i] !== b.data[i] ||
        a.data[i + 1] !== b.data[i + 1] ||
        a.data[i + 2] !== b.data[i + 2]
      ) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const within = (inner: Rect, outer: Rect, slack: number): boolean =>
  inner.x >= outer.x - slack &&
  inner.y >= outer.y - slack &&
  inner.x + inner.w <= outer.x + outer.w + slack &&
  inner.y + inner.h <= outer.y + outer.h + slack;

describe("[P3-04] banner render (worker): size, safe area, preview parity, contrast", () => {
  it("renders PNGs of exactly 1600 × 900", async () => {
    for (const png of pngs) {
      const meta = await sharp(png).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", BANNER_WIDTH, BANNER_HEIGHT]);
    }
  });

  it("longest text, both styles: nothing outside the safe area changes, and the ink sits in the layout's box", () => {
    cases.forEach((c, i) => {
      const art = arts.get(c.template);
      const banner = banners[i];
      if (!art || !banner) throw new Error("missing render");
      const box = diffBox(art, banner);
      expect(box, c.template).not.toBeNull();
      if (!box) return;
      expect(within(box, BANNER_SAFE, 0), `${c.template} ${JSON.stringify(box)}`).toBe(true);
      const { layout } = bannerSvg(c.spec, GLYPHS);
      // Anti-aliasing may touch the pixel next to the bound.
      expect(
        within(box, layout.box, 1),
        `${c.template} ${JSON.stringify(box)} vs ${JSON.stringify(layout.box)}`,
      ).toBe(true);
    });
  });

  it("each template's text colours reach 4.5:1 against every pixel of its text zone", () => {
    for (const t of BANNER_TEMPLATES) {
      const art = arts.get(t.id);
      if (!art) throw new Error("missing art");
      let lo = Infinity;
      let hi = -Infinity;
      for (let y = t.zone.y; y < t.zone.y + t.zone.h; y++)
        for (let x = t.zone.x; x < t.zone.x + t.zone.w; x++) {
          const i = (y * art.width + x) * art.channels;
          const l = lum(art.data[i] ?? 0, art.data[i + 1] ?? 0, art.data[i + 2] ?? 0);
          lo = Math.min(lo, l);
          hi = Math.max(hi, l);
        }
      for (const c of t.colours) {
        const l = hexLum(c.hex);
        // The zone's darkest and lightest pixels bound it; a colour inside that range meets itself (1:1).
        const worst = l >= lo && l <= hi ? 1 : Math.min(contrast(l, lo), contrast(l, hi));
        expect(worst, `${t.id}/${c.id}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("splits the child's frames and refuses a truncated or miscounted stream", () => {
    const frame = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
    const two = Buffer.concat([frame(Buffer.from("ab")), frame(Buffer.from("c"))]);
    expect(splitFrames(two, 2).map((f) => f.toString())).toEqual(["ab", "c"]);
    expect(() => splitFrames(two, 1)).toThrow(BannerRenderFailed);
    expect(() => splitFrames(two.subarray(0, 5), 2)).toThrow(BannerRenderFailed);
  });

  it("an invalid input makes the child exit non-zero (BannerRenderFailed), never a partial image", async () => {
    await expect(
      renderBannerPngs({ renders: [{ kind: "art", template: "neon" as BannerTemplateId }] }),
    ).rejects.toBeInstanceOf(BannerRenderFailed);
  }, 30_000);

  it("[P3-04] a failed render says why: the child's last error lines are in the message", async () => {
    await expect(
      renderBannerPngs({ renders: [{ kind: "art", template: "neon" as BannerTemplateId }] }),
    ).rejects.toThrow(/^banner render exit: .*invalid render input/s);
  }, 30_000);
});
