import { describe, expect, it } from "vitest";
import { photoSrcSets, variantFileName } from "./uploads";

const SET = "0123456789abcdef";
const BASE = "https://cdn.example/public/shops/s1/u1/";
const cover = { set: SET, formats: ["avif", "webp"] as const, widths: [640, 1280, 1920] };

describe("[P5-08] photoSrcSets: a stored photo URL → the srcset of its own set (E2)", () => {
  it("lists every width of the set, narrowest first, in each format, from the largest WebP's URL", () => {
    const url = `${BASE}${variantFileName(cover, 1920, "webp")}`;
    expect(photoSrcSets(url)).toEqual({
      avif: [640, 1280, 1920]
        .map((w) => `${BASE}${SET}-aw_640_1280_1920-${String(w)}.avif ${String(w)}w`)
        .join(", "),
      webp: [640, 1280, 1920]
        .map((w) => `${BASE}${SET}-aw_640_1280_1920-${String(w)}.webp ${String(w)}w`)
        .join(", "),
    });
  });

  it("a WebP-only set has no AVIF srcset", () => {
    const url = `${BASE}${variantFileName({ set: SET, formats: ["webp"], widths: [1600] }, 1600, "webp")}`;
    expect(photoSrcSets(url)).toEqual({ avif: null, webp: `${BASE}${SET}-w_1600-1600.webp 1600w` });
  });

  it("an older upload's name, a demo photo or anything odd → null (shown as it is)", () => {
    for (const url of [
      `${BASE}3fa9c0d1e2b4a5f6-1920.webp`, // pre-E2 upload: per-file hash, no siblings named
      "/demo/shops/brew-cover.jpg",
      `${BASE}${SET}-aw_640_1280-1920.webp`, // own width not in the list
      `${BASE}${SET}-w_640_1280-640.avif`, // format not in the set
      `${BASE}${SET}-aw_1280_640-640.webp`, // widths out of order
      `${BASE}${SET}-aw_640_640-640.webp`, // a width twice
      `${BASE}${SET}-aw_10_20_30_40_50-50.webp`, // more widths than any purpose writes
      `${BASE}${SET}-aw_640-640.webp?w=4000`, // a query: never rewritten
      `${BASE}${SET}-aw_640-640.webp#x`,
      `${BASE}../${SET}-aw_640-640.webp/..`,
      `${SET}-aw_640-640.webp`, // no path
    ])
      expect(photoSrcSets(url), url).toBeNull();
  });

  it("only the last path segment changes: the srcset stays under the stored URL's own directory", () => {
    const sets = photoSrcSets(`${BASE}${variantFileName(cover, 640, "avif")}`);
    for (const entry of `${sets?.avif ?? ""}, ${sets?.webp ?? ""}`.split(", "))
      expect(entry.startsWith(BASE)).toBe(true);
  });

  it("variantFileName refuses a member outside its own set", () => {
    expect(() => variantFileName(cover, 800, "webp")).toThrow(/not a variant/);
    expect(() => variantFileName({ ...cover, formats: ["webp"] }, 640, "avif")).toThrow(
      /not a variant/,
    );
    expect(() => variantFileName({ ...cover, set: "XYZ" }, 640, "webp")).toThrow(/not a variant/);
  });
});
