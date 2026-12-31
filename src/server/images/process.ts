import "server-only";
import { createHash } from "node:crypto";
import decodeHeic from "heic-decode";
import sharp, {
  type AvifOptions,
  type Metadata,
  type Sharp,
  type SharpOptions,
  type WebpOptions,
} from "sharp";
import {
  MAX_UPLOAD_BYTES,
  UPLOAD_CONTENT_TYPES,
  type UploadContentType,
  type UploadPurpose,
} from "@/lib/uploads";
import { ImageRejected, type RejectReason } from "./rejected";

/**
 * The image pipeline's core (P2-05, SECURITY §8, ARCHITECTURE §8): bytes in, freshly encoded variants out, or a
 * typed rejection. Nothing from the input survives except pixels: every output is a new AVIF/WebP encode with no
 * metadata (sharp writes none unless asked), so EXIF/GPS, appended payloads and colour-profile tricks are gone.
 *
 * Order matters: size → magic bytes → animation marker → header dimensions and page count (pixel limit, before
 * any decode) → decode (failOn "error": truncated or corrupt files fail) → resize/encode. It runs inside the
 * image thread (`thread.ts`: resource limits + a hard time limit), never on the worker's main thread.
 *
 * libvips ships loaders for SVG, TIFF, GIF, HEIF/AVIF and more; all of them are blocked for this process and
 * only the JPEG, PNG and WebP buffer loaders are allowed (security design check, 30 Nov). HEIC is decoded by
 * libheif (wasm) and handed to sharp as raw pixels.
 */
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({
  operation: ["VipsForeignLoadJpegBuffer", "VipsForeignLoadPngBuffer", "VipsForeignLoadWebpBuffer"],
});
sharp.cache(false);
sharp.concurrency(1);

export type ImagePurpose = UploadPurpose;
export { MAX_UPLOAD_BYTES, UPLOAD_CONTENT_TYPES, type UploadContentType };
/** 50 MP: an iPhone 15+ default photo is 24.5 MP; a decoded RGBA frame stays ≤ ~200 MB at concurrency 1. */
export const MAX_INPUT_PIXELS = 50_000_000;
export const MAX_SIDE = 8192;
export const MIN_SIDE = 32;
/** libvips stops a single pipeline after this; the thread's own hard limit is the backstop. */
const SHARP_TIMEOUT_S = 30;

export { ImageRejected, type RejectReason };

export type ProcessedVariant = {
  format: "avif" | "webp";
  width: number;
  height: number;
  body: Buffer;
  /** First 16 hex chars of the output's SHA-256: the content hash in its public key. */
  hash: string;
};

/**
 * Widths per purpose; `aspect` (width / height) crops to that shape from the centre: 1:1 logos and rewards, 16:9
 * offer banners (the cropper already did; this makes it certain, also for a HEIC the browser couldn't crop).
 */
const SIZES: Record<
  ImagePurpose,
  { widths: number[]; aspect?: number; formats: ("avif" | "webp")[] }
> = {
  logo: { widths: [128, 256, 512], aspect: 1, formats: ["avif", "webp"] },
  cover: { widths: [640, 1280, 1920], formats: ["avif", "webp"] },
  gallery: { widths: [640, 1280], formats: ["avif", "webp"] },
  // P5-08 E2: 192 for the 44–96 px boxes rewards are shown in (a 3x phone's 56 px box), beside the larger two.
  reward: { widths: [192, 512, 1024], aspect: 1, formats: ["avif", "webp"] },
  receipt: { widths: [1600], formats: ["webp"] },
  // P3-04: 16:9 offer banners (rendered 1600 × 900 or cropped to it), shown uncropped on every surface.
  offer_banner: { widths: [640, 1280], aspect: 16 / 9, formats: ["avif", "webp"] },
  // P4-01: marketplace photos as the shop gallery (card 640, detail 1280), uncropped (DECISIONS 10 Dec).
  listing: { widths: [640, 1280], formats: ["avif", "webp"] },
};

/** Step-E settings: every output but a photo's large widths (banners carry text, receipts are read). */
const AVIF_BASE = { quality: 55, effort: 4, chromaSubsampling: "4:4:4" } as const;
const WEBP_BASE = { quality: 78, effort: 4 } as const;
/** Purposes that are only looked at: their large widths take the smaller settings. */
const PHOTOS: ReadonlySet<ImagePurpose> = new Set(["cover", "gallery", "listing"]);

/**
 * The encoder settings of one output (P5-08 E3, plan §9). A cover's 1280 is what a 3x phone picks and its 1920 what
 * a 2x desktop (and Safari on a 430–440 px 3x phone) picks; at those widths a detailed photo was 153 / 345 KB AVIF.
 * There the AVIF is 4:2:0 at a lower quality (the extra pixels are shown smaller than 1:1 or at 2x, where the loss
 * doesn't show; crops compared at the displayed size) and the WebP, which no supported browser picks over the AVIF,
 * q65 at effort 6. Shop gallery and listing photos the same at 1280 (FOLLOWUPS 250): on the six samples in phone
 * shapes the AVIF went from 37–294 to 24–189 KB, over 120 KB for 3 of 12 instead of 6. Effort stays 4 for AVIF: 6
 * took 2.5× the time for ~2% fewer bytes. Every value is set here.
 */
export function encoderOptions(purpose: ImagePurpose, width: number, format: "avif"): AvifOptions;
export function encoderOptions(purpose: ImagePurpose, width: number, format: "webp"): WebpOptions;
export function encoderOptions(
  purpose: ImagePurpose,
  width: number,
  format: "avif" | "webp",
): AvifOptions | WebpOptions {
  if (!PHOTOS.has(purpose) || width < 1280) return format === "avif" ? AVIF_BASE : WEBP_BASE;
  if (format === "webp") return { quality: 65, effort: 6 };
  return { quality: width >= 1920 ? 40 : 45, effort: 4, chromaSubsampling: "4:2:0" };
}

/** HEIC still images only: the major brand, or `mif1` with a HEVC brand among the compatible ones (not AVIF). */
const HEIC_MAJOR = new Set(["heic", "heix"]);

function heicBrandOk(buf: Buffer): boolean {
  const major = buf.toString("ascii", 8, 12);
  if (HEIC_MAJOR.has(major)) return true;
  if (major !== "mif1") return false;
  const boxSize = buf.readUInt32BE(0);
  const end = Math.min(boxSize, buf.length);
  for (let at = 16; at + 4 <= end; at += 4)
    if (HEIC_MAJOR.has(buf.toString("ascii", at, at + 4))) return true;
  return false;
}

/** The real type from the first bytes, or null for anything that isn't one of the accepted image formats. */
export function sniffImageType(buf: Buffer): UploadContentType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return "image/png";
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  if (buf.length >= 16 && buf.toString("ascii", 4, 8) === "ftyp" && heicBrandOk(buf))
    return "image/heic";
  return null;
}

const family = (t: UploadContentType): string => (t === "image/heif" ? "image/heic" : t);
const SHARP_FORMAT: Partial<Record<UploadContentType, string>> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

/** APNG: an `acTL` chunk before the first `IDAT`. libvips would quietly take frame one; we refuse instead. */
function pngIsAnimated(buf: Buffer): boolean {
  let at = 8;
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString("ascii", at + 4, at + 8);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    at += 12 + len;
  }
  return false;
}

/** Every option SECURITY §14 cares about is set here, never left to sharp's default. */
const SHARP_INPUT = {
  limitInputPixels: MAX_INPUT_PIXELS,
  unlimited: false,
  failOn: "error",
  sequentialRead: true,
} as const satisfies SharpOptions;

function checkDimensions(width: number | undefined, height: number | undefined): void {
  if (!width || !height) throw new ImageRejected("undecodable");
  if (width * height > MAX_INPUT_PIXELS || width > MAX_SIDE || height > MAX_SIDE)
    throw new ImageRejected("too_many_pixels");
  if (width < MIN_SIDE || height < MIN_SIDE) throw new ImageRejected("too_small");
}

const rawPipeline = (data: Buffer, width: number, height: number, channels: 3 | 4): Sharp =>
  sharp(data, { raw: { width, height, channels } });

async function decodeHeicStill(buf: Buffer): Promise<Sharp> {
  let images: Awaited<ReturnType<typeof decodeHeic.all>>;
  try {
    images = await decodeHeic.all({ buffer: buf });
  } catch {
    throw new ImageRejected("undecodable");
  }
  try {
    // A burst or sequence is not a still photo; a single top-level image only.
    if (images.length !== 1) throw new ImageRejected("animated");
    const only = images[0];
    if (!only) throw new ImageRejected("undecodable");
    // libheif reads the size from the image handle without decoding pixels: the bomb check runs first.
    checkDimensions(only.width, only.height);
    let raw: { width: number; height: number; data: Uint8ClampedArray };
    try {
      raw = await only.decode();
    } catch {
      throw new ImageRejected("undecodable");
    }
    const data = Buffer.from(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);
    return rawPipeline(Buffer.from(data), raw.width, raw.height, 4);
  } finally {
    images.dispose();
  }
}

/** A decoded, upright, single-frame pipeline for a JPEG, PNG or WebP. */
async function decodeRaster(buf: Buffer, type: UploadContentType): Promise<Sharp> {
  let meta: Metadata;
  try {
    // Header only (no pixels decoded), so sharp's own limit is off here and checkDimensions names the reason.
    meta = await sharp(buf, { ...SHARP_INPUT, limitInputPixels: false }).metadata();
  } catch {
    throw new ImageRejected("undecodable");
  }
  // The loader that read it must be the one for the declared type (no format confusion past the sniff).
  if (meta.format !== SHARP_FORMAT[type]) throw new ImageRejected("type_mismatch");
  if ((meta.pages ?? 1) > 1) throw new ImageRejected("animated");
  checkDimensions(meta.width, meta.height);
  // Decode once fully so truncated/corrupt data fails here, not halfway through an encode.
  try {
    const { data, info } = await sharp(buf, SHARP_INPUT)
      .timeout({ seconds: SHARP_TIMEOUT_S })
      .rotate()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return rawPipeline(data, info.width, info.height, info.channels as 3 | 4);
  } catch {
    throw new ImageRejected("undecodable");
  }
}

export async function processImage(
  buf: Buffer,
  declared: UploadContentType,
  purpose: ImagePurpose,
): Promise<{ variants: ProcessedVariant[] }> {
  if (buf.length === 0) throw new ImageRejected("empty");
  if (buf.length > MAX_UPLOAD_BYTES) throw new ImageRejected("too_large");
  const actual = sniffImageType(buf);
  if (!actual || family(actual) !== family(declared)) throw new ImageRejected("type_mismatch");
  if (actual === "image/png" && pngIsAnimated(buf)) throw new ImageRejected("animated");

  const base =
    actual === "image/heic" ? await decodeHeicStill(buf) : await decodeRaster(buf, actual);
  const { width: srcW, height: srcH } = await base.metadata();
  const spec = SIZES[purpose];
  const { aspect } = spec;
  // The widest the source allows in the purpose's shape. Never upscale: widths above it collapse to one variant.
  const srcSide = aspect ? Math.min(srcW, Math.floor(srcH * aspect)) : srcW;
  const widths = [...new Set(spec.widths.map((w) => Math.max(1, Math.min(w, srcSide))))];

  const variants: ProcessedVariant[] = [];
  for (const width of widths) {
    const resized = base
      .clone()
      .timeout({ seconds: SHARP_TIMEOUT_S })
      .resize(
        aspect
          ? {
              width,
              height: Math.max(1, Math.round(width / aspect)),
              fit: "cover",
              position: "centre",
            }
          : { width, withoutEnlargement: true },
      );
    for (const format of spec.formats) {
      const { data, info } = await (
        format === "avif"
          ? resized.clone().avif(encoderOptions(purpose, width, "avif"))
          : resized.clone().webp(encoderOptions(purpose, width, "webp"))
      ).toBuffer({ resolveWithObject: true });
      variants.push({
        format,
        width: info.width,
        height: info.height,
        body: data,
        hash: createHash("sha256").update(data).digest("hex").slice(0, 16),
      });
    }
  }
  return { variants };
}

/** The print kit's logo side in pixels (P2-06): about 600 dpi at the poster's 22 mm mark. */
export const PRINT_LOGO_PX = 512;

/**
 * P2-06: the shop's logo as a square PNG for the QR & NFC kit PDFs (pdfkit draws only PNG and JPEG). The input is
 * a stored logo (a WebP this pipeline encoded, or a demo shop's PNG/JPEG/WebP), still decoded with the same
 * guards as an upload: size, magic bytes, header dimensions, one frame, a full decode before encoding.
 */
export async function printPng(buf: Buffer, side = PRINT_LOGO_PX): Promise<Buffer> {
  if (buf.length === 0) throw new ImageRejected("empty");
  if (buf.length > MAX_UPLOAD_BYTES) throw new ImageRejected("too_large");
  const actual = sniffImageType(buf);
  if (!actual || actual === "image/heic") throw new ImageRejected("type_mismatch");
  if (actual === "image/png" && pngIsAnimated(buf)) throw new ImageRejected("animated");
  const base = await decodeRaster(buf, actual);
  const { width, height } = await base.metadata();
  const size = Math.min(side, width, height);
  return base
    .timeout({ seconds: SHARP_TIMEOUT_S })
    .resize({ width: size, height: size, fit: "cover", position: "centre" })
    .flatten({ background: "#ffffff" })
    .png({ compressionLevel: 9 })
    .toBuffer();
}
