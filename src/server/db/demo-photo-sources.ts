import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * P4-10 D2: the demo listings' committed photos and their sources (`seed-assets/listings/sources.json`: file, the
 * listing's title, the stock page, photographer, licence, fetch date). Plain data and checks only (no storage, no
 * services), so the unit test reads it without the seed.
 */

/** Read from the working directory: the repo root under tsx, `/app` in the image (`Dockerfile` copies the folder). */
export const DEMO_PHOTO_DIR = path.resolve(process.cwd(), "src/server/db/seed-assets/listings");
export const DEMO_PHOTO_SOURCES = "sources.json";

/** A plain lower-case file name in the folder itself (no path, no dot files): the seed reads only these. */
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,79}\.jpg$/;
/** DR-04 (human 18 Dec): CC0 stock sites too (found through Openverse), as the Pexels/Unsplash fetch was refused. */
const SOURCE_HOSTS = new Set([
  "www.pexels.com",
  "unsplash.com",
  "stocksnap.io",
  "www.rawpixel.com",
]);

export const photoSource = z
  .object({
    file: z.string().regex(FILE_NAME),
    /** The demo listing's exact title (`DEMO_LISTINGS`). */
    listing: z.string().min(1).max(120),
    /** The photo's own page on the stock site. */
    page: z.url({ protocol: /^https$/ }).refine((u) => SOURCE_HOSTS.has(new URL(u).hostname), {
      error: "a Pexels, Unsplash, StockSnap or rawpixel page",
    }),
    photographer: z.string().min(1).max(100),
    licence: z.enum(["Pexels License", "Unsplash License", "CC0"]),
    fetched: z.iso.date(),
  })
  .strict();
export type PhotoSource = z.infer<typeof photoSource>;

export const photoSources = z
  .array(photoSource)
  .refine((all) => new Set(all.map((s) => s.file)).size === all.length, {
    error: "each file once",
  });

/** The folder's `sources.json` (none: no photos). A malformed one stops the seed loudly. */
export async function readPhotoSources(dir: string = DEMO_PHOTO_DIR): Promise<PhotoSource[]> {
  let raw: string;
  try {
    raw = await readFile(path.join(dir, DEMO_PHOTO_SOURCES), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  return photoSources.parse(JSON.parse(raw));
}

/** The photos for one listing, in the manifest's order. */
export const photosFor = (sources: readonly PhotoSource[], title: string): PhotoSource[] =>
  sources.filter((s) => s.listing === title);

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
export const isJpeg = (bytes: Buffer): boolean =>
  bytes.length > JPEG_MAGIC.length && bytes.subarray(0, JPEG_MAGIC.length).equals(JPEG_MAGIC);

/**
 * D2 security review LOW 6: the metadata segment a committed asset still carries, or null. APP1 holds Exif (camera,
 * GPS) and XMP; APP13 holds IPTC (names, places). The pipeline strips them anyway, but a stock photo is committed
 * without them. Walks the marker segments up to the image data (SOS); a truncated file answers "truncated".
 */
export function metadataSegment(bytes: Buffer): "APP1" | "APP13" | "truncated" | null {
  if (!isJpeg(bytes)) return "truncated";
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return "truncated";
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null; // image data (or the end): no header segments follow
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2; // a marker without a length
      continue;
    }
    if (marker === 0xe1) return "APP1";
    if (marker === 0xed) return "APP13";
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return "truncated";
}
