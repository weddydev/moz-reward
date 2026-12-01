import { describe, expect, it } from "vitest";
import {
  CROP_ASPECT,
  clampView,
  coverScale,
  outputSize,
  outputType,
  sourceRect,
  ZOOM_MAX,
  zoomTo,
} from "./crop";

const PORTRAIT = { w: 3000, h: 4000 };
const LANDSCAPE = { w: 4000, h: 3000 };
const SQUARE_FRAME = { w: 300, h: 300 };
const WIDE_FRAME = { w: 320, h: 180 };

describe("[P2-05] cropper geometry", () => {
  it("at zoom 1 with no offset a portrait photo in a square frame crops its middle square", () => {
    const r = sourceRect({ zoom: 1, x: 0, y: 0 }, PORTRAIT, SQUARE_FRAME);
    expect(r.sw).toBeCloseTo(3000, 6);
    expect(r.sh).toBeCloseTo(3000, 6);
    expect(r.sx).toBeCloseTo(0, 6);
    expect(r.sy).toBeCloseTo(500, 6);
  });

  it("keeps the frame's aspect in the source rect for every purpose", () => {
    for (const aspect of Object.values(CROP_ASPECT)) {
      const frame = { w: 320, h: 320 / aspect };
      for (const img of [PORTRAIT, LANDSCAPE, { w: 800, h: 800 }]) {
        const r = sourceRect({ zoom: 1.7, x: 40, y: -25 }, img, frame);
        expect(r.sw / r.sh).toBeCloseTo(aspect, 6);
      }
    }
  });

  it("can't drag the image off the frame: the offset is clamped so the photo still covers it", () => {
    const v = clampView({ zoom: 1, x: 9999, y: -9999 }, LANDSCAPE, WIDE_FRAME);
    // 4000×3000 covering 320×180: scale 0.08 → 320×240 drawn, so x can't move, y up to 30 either way.
    expect(v.x).toBe(0);
    expect(v.y).toBeCloseTo(-30, 6);
    const r = sourceRect(v, LANDSCAPE, WIDE_FRAME);
    expect(r.sy + r.sh).toBeCloseTo(3000, 6);
  });

  it("clamps zoom to 1…4 and treats NaN as no change", () => {
    expect(clampView({ zoom: 0.2, x: 0, y: 0 }, PORTRAIT, SQUARE_FRAME).zoom).toBe(1);
    expect(clampView({ zoom: 99, x: 0, y: 0 }, PORTRAIT, SQUARE_FRAME).zoom).toBe(ZOOM_MAX);
    expect(clampView({ zoom: Number.NaN, x: Number.NaN, y: 0 }, PORTRAIT, SQUARE_FRAME)).toEqual({
      zoom: 1,
      x: 0,
      y: 0,
    });
  });

  it("zooming keeps the point under the frame's centre in the middle", () => {
    const before = clampView({ zoom: 2, x: 60, y: -40 }, PORTRAIT, SQUARE_FRAME);
    const r1 = sourceRect(before, PORTRAIT, SQUARE_FRAME);
    const after = zoomTo(before, 3, PORTRAIT, SQUARE_FRAME);
    const r2 = sourceRect(after, PORTRAIT, SQUARE_FRAME);
    expect(r2.sw).toBeCloseTo((r1.sw * 2) / 3, 6);
    expect(r1.sx + r1.sw / 2).toBeCloseTo(r2.sx + r2.sw / 2, 6);
    expect(r1.sy + r1.sh / 2).toBeCloseTo(r2.sy + r2.sh / 2, 6);
  });

  it("coverScale is the larger of the two ratios", () => {
    expect(coverScale(PORTRAIT, SQUARE_FRAME)).toBeCloseTo(0.1, 9);
    expect(coverScale(LANDSCAPE, WIDE_FRAME)).toBeCloseTo(0.08, 9);
  });
});

describe("[P2-05] cropper output", () => {
  it("caps the width per purpose, never upscales a small crop, and keeps the aspect", () => {
    expect(outputSize({ sx: 0, sy: 0, sw: 3000, sh: 3000 }, "logo")).toEqual({ w: 1024, h: 1024 });
    expect(outputSize({ sx: 0, sy: 0, sw: 4000, sh: 2250 }, "cover")).toEqual({ w: 1920, h: 1080 });
    expect(outputSize({ sx: 0, sy: 0, sw: 600, sh: 450 }, "gallery")).toEqual({ w: 600, h: 450 });
    expect(outputSize({ sx: 0, sy: 0, sw: 0.3, sh: 0.3 }, "logo")).toEqual({ w: 1, h: 1 });
  });

  it("keeps PNG for a logo that may be transparent, JPEG otherwise", () => {
    expect(outputType("logo", "image/png")).toBe("image/png");
    expect(outputType("logo", "image/webp")).toBe("image/png");
    expect(outputType("logo", "image/jpeg")).toBe("image/jpeg");
    expect(outputType("cover", "image/png")).toBe("image/jpeg");
    expect(outputType("gallery", "image/webp")).toBe("image/jpeg");
  });
});
