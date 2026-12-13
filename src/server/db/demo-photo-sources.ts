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
const SOURCE_HOSTS = new Set(["www.pexels.com", "unsplash.com"]);

export const photoSource = z
  .object({
    file: z.string().regex(FILE_NAME),
    /** The demo listing's exact title (`DEMO_LISTINGS`). */
    listing: z.string().min(1).max(120),
    /** The photo's own page on the stock site. */
    page: z.url({ protocol: /^https$/ }).refine((u) => SOURCE_HOSTS.has(new URL(u).hostname), {
      error: "a Pexels or Unsplash page",
    }),
    photographer: z.string().min(1).max(100),
    licence: z.enum(["Pexels License", "Unsplash License"]),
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
