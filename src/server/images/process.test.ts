import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import sharp, { type Sharp } from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  encoderOptions,
  ImageRejected,
  MAX_UPLOAD_BYTES,
  processImage,
  sniffImageType,
  type ProcessedVariant,
} from "./process";

// Real encodes: seconds each on a loaded laptop (KI-395). No test here judges the time.
vi.setConfig({ testTimeout: 30_000 });

const HEIC = readFileSync("tests/fixtures/images/sample.heic");

/** A smooth gradient: real pixels, cheap to encode (noise makes AVIF encodes take seconds). */
function gradient(width: number, height: number): Sharp {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = Math.round((x / width) * 255);
      raw[i + 1] = Math.round((y / height) * 255);
      raw[i + 2] = 120;
    }
  return sharp(raw, { raw: { width, height, channels: 3 } });
}

const jpegWithGps = (): Promise<Buffer> =>
  gradient(800, 600)
    .jpeg()
    .withExif({
      IFD0: { Make: "SpyCam", Model: "X1", Copyright: "secret-owner" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "51/1 30/1 0/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "0/1 7/1 0/1",
      },
    })
    .toBuffer();

/** A PNG whose header claims width × height with one tiny IDAT: decoding it would need gigabytes. */
function pngClaiming(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])));
    return Buffer.concat([len, Buffer.from(type, "ascii"), data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.alloc(1024))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function frames(n: number): Promise<Buffer[]> {
  return Promise.all(
    Array.from({ length: n }, (_, i) =>
      sharp({
        create: { width: 40, height: 40, channels: 3, background: { r: i * 60, g: 0, b: 0 } },
      })
        .png()
        .toBuffer(),
    ),
  );
}

const animatedWebp = async (): Promise<Buffer> =>
  sharp(await frames(3), { join: { animated: true } })
    .webp()
    .toBuffer();

const animatedGif = async (): Promise<Buffer> =>
  sharp(await frames(3), { join: { animated: true } })
    .gif()
    .toBuffer();

async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ImageRejected) return err.reason;
    throw err;
  }
  throw new Error("expected a rejection");
}

/**
 * Metadata of an output. The pipeline blocks every libvips loader but JPEG/PNG/WebP for the whole process, so an
 * AVIF output is checked from its bytes: an AVIF `ftyp` brand, and no `Exif` item or XMP packet anywhere.
 */
async function assertClean(v: ProcessedVariant): Promise<void> {
  for (const marker of ["Exif", "GPS", "<x:xmpmeta", "http://ns.adobe.com/xap"])
    expect(v.body.includes(Buffer.from(marker)), marker).toBe(false);
  if (v.format === "avif") {
    expect(v.body.toString("ascii", 4, 12)).toBe("ftypavif");
    return;
  }
  const m = await sharp(v.body).metadata();
  expect(m.format).toBe("webp");
  expect(m.exif).toBeUndefined();
  expect(m.xmp).toBeUndefined();
  expect(m.iptc).toBeUndefined();
  expect(m.icc).toBeUndefined();
}

const webpOf = (vs: ProcessedVariant[]): ProcessedVariant => vs.find((v) => v.format === "webp")!;

describe("[P2-05] image pipeline: magic bytes", () => {
  it("names the real type from the first bytes, never from the declared one", async () => {
    expect(sniffImageType(await gradient(8, 8).jpeg().toBuffer())).toBe("image/jpeg");
    expect(sniffImageType(await gradient(8, 8).png().toBuffer())).toBe("image/png");
    expect(sniffImageType(await gradient(8, 8).webp().toBuffer())).toBe("image/webp");
    expect(sniffImageType(HEIC)).toBe("image/heic");
    expect(sniffImageType(await animatedGif())).toBeNull();
    expect(sniffImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffImageType(Buffer.from("<!doctype html><script>alert(1)</script>"))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("[P2-05] image pipeline: accepted inputs are re-encoded and stripped", () => {
  it("a JPEG with GPS EXIF comes out as AVIF + WebP variants with no EXIF, GPS, XMP or ICC", async () => {
    const out = await processImage(await jpegWithGps(), "image/jpeg", "cover");
    // 800 px wide: 640, then the source width instead of an upscaled 1280/1920.
    expect(out.variants.map((v) => `${v.format}:${v.width}`).sort()).toEqual(
      ["avif:640", "avif:800", "webp:640", "webp:800"].sort(),
    );
    for (const v of out.variants) {
      await assertClean(v);
      expect(v.body.includes(Buffer.from("SpyCam"))).toBe(false);
      expect(v.body.includes(Buffer.from("secret-owner"))).toBe(false);
      expect(v.hash).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it("makes every size a purpose needs, never upscaling", async () => {
    const big = await gradient(2400, 1600).jpeg().toBuffer();
    const cover = await processImage(big, "image/jpeg", "cover");
    expect([...new Set(cover.variants.map((v) => v.width))].sort((a, b) => a - b)).toEqual([
      640, 1280, 1920,
    ]);
    const logo = await processImage(big, "image/jpeg", "logo");
    for (const v of logo.variants) expect(v.height).toBe(v.width);
    expect([...new Set(logo.variants.map((v) => v.width))].sort((a, b) => a - b)).toEqual([
      128, 256, 512,
    ]);
    // C-61: the reward picture is square too, whatever the browser sent.
    const reward = await processImage(big, "image/jpeg", "reward");
    for (const v of reward.variants) expect(v.height).toBe(v.width);
    // P5-08 E2: plus a 192 for its 44–96 px boxes (a 3x phone's 56 px box).
    expect([...new Set(reward.variants.map((v) => v.width))].sort((a, b) => a - b)).toEqual([
      192, 512, 1024,
    ]);
  }, 30_000);

  it("[P3-04] an offer banner comes out 16:9 from the centre, whatever shape was sent, never upscaled", async () => {
    // A square photo (a HEIC the browser couldn't crop is sent as it is).
    const square = await processImage(
      await gradient(1600, 1600).jpeg().toBuffer(),
      "image/jpeg",
      "offer_banner",
    );
    for (const v of square.variants) expect(v.height).toBe(Math.round(v.width / (16 / 9)));
    expect([...new Set(square.variants.map((v) => v.width))].sort((a, b) => a - b)).toEqual([
      640, 1280,
    ]);
    // A short, wide strip: the width is bounded by its height × 16/9 (no upscale).
    const strip = await processImage(
      await gradient(2000, 270).jpeg().toBuffer(),
      "image/jpeg",
      "offer_banner",
    );
    expect([...new Set(strip.variants.map((v) => v.width))]).toEqual([480]);
    for (const v of strip.variants) expect(v.height).toBe(270);
  }, 30_000);

  it("a receipt photo becomes WebP only", async () => {
    const out = await processImage(await jpegWithGps(), "image/jpeg", "receipt");
    expect(out.variants.every((v) => v.format === "webp")).toBe(true);
  });

  it("converts a HEIC photo", async () => {
    const out = await processImage(HEIC, "image/heic", "gallery");
    expect(out.variants.length).toBeGreaterThan(0);
    const webp = webpOf(out.variants);
    expect(webp.width).toBe(96);
    await assertClean(webp);
  });

  it("a polyglot (real JPEG + appended HTML) is sanitised: the payload doesn't survive", async () => {
    const poly = Buffer.concat([
      await gradient(200, 200).jpeg().toBuffer(),
      Buffer.from("<html><script>alert(document.cookie)</script></html>"),
    ]);
    const out = await processImage(poly, "image/jpeg", "gallery");
    for (const v of out.variants) expect(v.body.includes(Buffer.from("<script"))).toBe(false);
  });
});

describe("[P2-05] image pipeline: rejected inputs", () => {
  it.each([
    [
      "SVG",
      () => Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"),
      "image/png",
      "type_mismatch",
    ],
    [
      "HTML polyglot head",
      () => Buffer.from("<html>\xFF\xD8\xFF</html>"),
      "image/jpeg",
      "type_mismatch",
    ],
    ["zero bytes", () => Buffer.alloc(0), "image/jpeg", "empty"],
  ] as const)("%s", async (_name, make, declared, reason) => {
    expect(await rejection(processImage(make(), declared, "gallery"))).toBe(reason);
  });

  it("a wrong extension / declared type (PNG bytes declared as JPEG)", async () => {
    const png = await gradient(100, 100).png().toBuffer();
    expect(await rejection(processImage(png, "image/jpeg", "gallery"))).toBe("type_mismatch");
  });

  it("an animated GIF (any declared type) and an animated WebP", async () => {
    expect(await rejection(processImage(await animatedGif(), "image/png", "gallery"))).toBe(
      "type_mismatch",
    );
    expect(await rejection(processImage(await animatedWebp(), "image/webp", "gallery"))).toBe(
      "animated",
    );
  });

  it("an animated PNG (acTL chunk)", async () => {
    const png = await gradient(64, 64).png().toBuffer();
    const actl = Buffer.concat([
      Buffer.from([0, 0, 0, 8]),
      Buffer.from("acTL"),
      Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]),
      Buffer.alloc(4),
    ]);
    const apng = Buffer.concat([png.subarray(0, 33), actl, png.subarray(33)]);
    expect(await rejection(processImage(apng, "image/png", "gallery"))).toBe("animated");
  });

  it("an AVIF declared as HEIC, and HEIC bytes declared as JPEG", async () => {
    const avif = await gradient(64, 64).avif().toBuffer();
    expect(await rejection(processImage(avif, "image/heic", "gallery"))).toBe("type_mismatch");
    expect(await rejection(processImage(HEIC, "image/jpeg", "gallery"))).toBe("type_mismatch");
  });

  it("the pixel limit lets a 24.5 MP phone photo through to decoding", async () => {
    // Header claims 5712 × 4284 (iPhone 15 default); the tiny IDAT then fails decoding, not the limit.
    expect(await rejection(processImage(pngClaiming(5712, 4284), "image/png", "gallery"))).toBe(
      "undecodable",
    );
  });

  it("a 20k × 20k PNG (decompression bomb) is refused before decoding", async () => {
    const bomb = pngClaiming(20_000, 20_000);
    expect(bomb.length).toBeLessThan(10_000);
    expect(await rejection(processImage(bomb, "image/png", "gallery"))).toBe("too_many_pixels");
  });

  it("a truncated JPEG", async () => {
    const full = await gradient(400, 400).jpeg().toBuffer();
    const cut = full.subarray(0, Math.floor(full.length / 2));
    expect(await rejection(processImage(cut, "image/jpeg", "gallery"))).toBe("undecodable");
  });

  it("an oversized file", async () => {
    const huge = Buffer.concat([
      await gradient(10, 10).jpeg().toBuffer(),
      Buffer.alloc(MAX_UPLOAD_BYTES),
    ]);
    expect(await rejection(processImage(huge, "image/jpeg", "gallery"))).toBe("too_large");
  });

  it("an image too small to show", async () => {
    const tiny = await gradient(8, 8).png().toBuffer();
    expect(await rejection(processImage(tiny, "image/png", "logo"))).toBe("too_small");
  });
});

describe("[P5-08] image pipeline: encoder settings per width", () => {
  it("a cover's large widths are encoded smaller: AVIF 4:2:0 at q45 (1280) and q40 (1920), WebP q65 effort 6", () => {
    // Step E3 (plan §9): the widths a 3x phone or a 2x desktop picks, within the 120 KB cover budget where the
    // photo allows; the 640 a 1x screen picks keeps the step-E settings.
    expect(encoderOptions("cover", 640, "avif")).toEqual({
      quality: 55,
      effort: 4,
      chromaSubsampling: "4:4:4",
    });
    expect(encoderOptions("cover", 640, "webp")).toEqual({ quality: 78, effort: 4 });
    expect(encoderOptions("cover", 1280, "avif")).toEqual({
      quality: 45,
      effort: 4,
      chromaSubsampling: "4:2:0",
    });
    expect(encoderOptions("cover", 1280, "webp")).toEqual({ quality: 65, effort: 6 });
    // A source narrower than 1920 gives a top width in between: the 1280 tier.
    expect(encoderOptions("cover", 1500, "avif")).toEqual(encoderOptions("cover", 1280, "avif"));
    expect(encoderOptions("cover", 1920, "avif")).toEqual({
      quality: 40,
      effort: 4,
      chromaSubsampling: "4:2:0",
    });
    expect(encoderOptions("cover", 1920, "webp")).toEqual({ quality: 65, effort: 6 });
  });

  it("[P5-14] shop gallery and listing photos: the 1280 a sharp phone picks is encoded as a cover's, the 640 is not", () => {
    for (const purpose of ["gallery", "listing"] as const)
      for (const width of [640, 1000, 1280]) {
        expect(encoderOptions(purpose, width, "avif")).toEqual(
          encoderOptions("cover", width, "avif"),
        );
        expect(encoderOptions(purpose, width, "webp")).toEqual(
          encoderOptions("cover", width, "webp"),
        );
      }
  });

  it("every other purpose keeps the step-E settings at every width (banners carry text; receipts are read)", () => {
    const others = [
      ["logo", 512],
      ["reward", 1024],
      ["receipt", 1600],
      ["offer_banner", 1280],
    ] as const;
    for (const [purpose, width] of others) {
      expect(encoderOptions(purpose, width, "avif"), purpose).toEqual({
        quality: 55,
        effort: 4,
        chromaSubsampling: "4:4:4",
      });
      expect(encoderOptions(purpose, width, "webp"), purpose).toEqual({ quality: 78, effort: 4 });
    }
  });
});
