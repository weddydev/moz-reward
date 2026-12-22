import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { MAX_UPLOAD_BYTES, PRIVATE_PURPOSES, type UploadPurpose } from "@/lib/uploads";
import { type UploadVariant, UPLOAD_PURPOSES, variantPrefixOf } from "@/lib/uploads";
import { variantKeys } from "@/server/images/variant-keys";
import type { Row } from "./transform";

/**
 * TEMPORARY (T-34, removed after P6-01). Which photos may move and what their files must be (fu-B-p601tool step E;
 * plan §7, review point 15), asked by the exporter before a file enters the archive and by the importer before it
 * enters production's bucket. The upload pipeline wrote these files as bare pictures, so anything more than a picture
 * is refused, never cleaned: a second encode would lose quality and break the stored sizes.
 */
export type MovedPhoto = {
  readonly id: string;
  readonly shopId: string;
  readonly variants: readonly UploadVariant[];
};

/** The upload pipeline's limits (`images/process.ts`, which would bring its decoders along). */
export const PHOTO_LIMITS = { side: 8192, pixels: 50_000_000 } as const;
/** A cover has the most files there are: three widths in two formats. */
const MAX_FILES = 6;
const side = z.number().int().min(1).max(PHOTO_LIMITS.side);
const VARIANTS = z
  .array(
    z.strictObject({
      format: z.enum(["avif", "webp"]),
      width: side,
      height: side,
      key: z.string().max(300),
    }),
  )
  .min(1)
  .max(MAX_FILES);
const PUBLIC = new Set<string>(
  UPLOAD_PURPOSES.filter((p: UploadPurpose) => !PRIVATE_PURPOSES.includes(p)),
);

function json(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}

/** The photo an `uploads` row names, or the column that keeps it from moving. */
export function movedPhoto(row: Row): MovedPhoto | "purpose" | "status" | "variants" {
  const { id, shopId, purpose } = row;
  if (!id || !shopId || !purpose || !PUBLIC.has(purpose)) return "purpose";
  if (row["status"] !== "ready") return "status";
  const read = VARIANTS.safeParse(json(row["variants"]));
  if (!read.success) return "variants";
  const prefix = variantPrefixOf({ id, shopId, purpose: "gallery" });
  const own = ({ key, format }: UploadVariant): boolean =>
    key.startsWith(prefix) &&
    /^[\w-]+\.(?:avif|webp)$/.test(key.slice(prefix.length)) &&
    key.endsWith(`.${format}`);
  const keys = new Set(read.data.map((v) => v.key));
  if (!read.data.every(own) || keys.size !== read.data.length) return "variants";
  return { id, shopId, variants: read.data };
}

/** A WebP of picture chunks only, which ends where it says: libvips takes one with something behind it. */
function bareWebp(b: Buffer): boolean {
  if (b.length < 20 || b.toString("latin1", 0, 4) !== "RIFF") return false;
  if (b.toString("latin1", 8, 12) !== "WEBP" || b.readUInt32LE(4) + 8 !== b.length) return false;
  let at = 12;
  while (at + 8 <= b.length) {
    if (!["VP8 ", "VP8L", "VP8X", "ALPH"].includes(b.toString("latin1", at, at + 4))) return false;
    const size = b.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return at === b.length;
}

/** A still AVIF of its three boxes, which ends where they do. Metadata items inside `meta` are sharp's to report. */
function bareAvif(b: Buffer): boolean {
  const names: string[] = [];
  let at = 0;
  while (at + 8 <= b.length) {
    const size = b.readUInt32BE(at);
    if (size < 8) return false;
    names.push(b.toString("latin1", at + 4, at + 8));
    at += size;
  }
  return (
    at === b.length && names.join() === "ftyp,meta,mdat" && b.toString("latin1", 8, 12) === "avif"
  );
}

const LOADERS = { operation: ["VipsForeignLoadWebpBuffer", "VipsForeignLoadHeifBuffer"] };
/** Leaves this process no other image loader (as `images/process.ts` does for uploads). The CLI's first step. */
export function onlyPhotoLoaders(): void {
  sharp.block({ operation: ["VipsForeignLoad"] });
  sharp.unblock(LOADERS);
}

/** What is wrong with one file, or null: a plain still picture of its row's type and size that decodes to the end. */
async function fault(bytes: Buffer, v: UploadVariant): Promise<string | null> {
  if (!(v.format === "webp" ? bareWebp(bytes) : bareAvif(bytes)))
    return `a file isn't a plain ${v.format}`;
  // Per call: `images/process.ts` shuts the AVIF loader when a process holds both.
  sharp.unblock(LOADERS);
  const open = () =>
    sharp(bytes, {
      limitInputPixels: PHOTO_LIMITS.pixels,
      unlimited: false,
      failOn: "error",
      sequentialRead: true,
    });
  try {
    const m = await open().metadata();
    const format = m.format === "heif" && m.compression === "av1" ? "avif" : m.format;
    if (format !== v.format) return `a file isn't a plain ${v.format}`;
    if (m.exif ?? m.xmp ?? m.iptc ?? m.icc ?? m.tifftagPhotoshop ?? m.comments)
      return "a file holds more than a picture (metadata)";
    if ((m.pages ?? 1) > 1) return "a file is animated";
    if (m.width !== v.width || m.height !== v.height) return "a file's size isn't its row's";
    await open().timeout({ seconds: 30 }).raw().toBuffer();
    return null;
  } catch {
    // libvips's own words can quote the file.
    return "a file doesn't decode";
  }
}

/** Why a photo can't move with these files (by key), or null. The words hold nothing from the files. */
export async function checkPhotoFiles(
  photo: MovedPhoto,
  files: ReadonlyMap<string, Buffer>,
): Promise<string | null> {
  const { variants } = photo;
  const found = variants.flatMap((v) => {
    const bytes = files.get(v.key);
    return bytes ? [{ v, bytes }] : [];
  });
  if (found.length !== variants.length || files.size !== variants.length)
    return "a file is missing, or there is one too many";
  // The names hold the files' hashes: today's of the whole set, an older one of its own file (`variant-keys.ts`).
  const hashed = found.map(({ v, bytes }) => ({
    ...v,
    hash: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
  }));
  const prefix = variantPrefixOf({ ...photo, purpose: "gallery" });
  const names = variantKeys(prefix, hashed);
  const older = hashed.map((v) => `${prefix}${v.hash}-${String(v.width)}.${v.format}`);
  const named = (as: readonly string[]) => variants.every((v, i) => v.key === as[i]);
  if (!named(names) && !named(older)) return "a file doesn't match the hash in its name";
  for (const { v, bytes } of found) {
    if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES)
      return "a file is empty or over 8 MB";
    const wrong = await fault(bytes, v);
    if (wrong !== null) return wrong;
  }
  return null;
}
