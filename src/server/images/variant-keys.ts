import "server-only";
import { createHash } from "node:crypto";
import { variantFileName, type VariantSet } from "@/lib/uploads";

/** One processed output as the key needs it (its own content hash, from `processImage`). */
export type KeyedVariant = { format: "avif" | "webp"; width: number; hash: string };

/**
 * The storage keys of one upload's processed files, in the order given (P5-08 E2). A complete set (every width in
 * every format, once) gets names that list their siblings (`variantFileName`), so a shop's one stored URL yields the
 * whole srcset; the set's hash covers every file's own content hash, so a key still changes whenever any file's
 * content does (the CDN caches them `immutable`). Anything else keeps the older `<hash>-<width>.<format>` name,
 * which claims no siblings, so a srcset never lists a file that wasn't written.
 */
export function variantKeys(prefix: string, processed: readonly KeyedVariant[]): string[] {
  const set = completeSet(processed);
  return processed.map((v) =>
    set
      ? `${prefix}${variantFileName(set, v.width, v.format)}`
      : `${prefix}${v.hash}-${String(v.width)}.${v.format}`,
  );
}

function completeSet(processed: readonly KeyedVariant[]): VariantSet | null {
  const formats = [...new Set(processed.map((v) => v.format))].sort();
  const widths = [...new Set(processed.map((v) => v.width))].sort((a, b) => a - b);
  const seen = new Set(processed.map((v) => `${v.format}:${String(v.width)}`));
  const complete =
    processed.length > 0 &&
    widths.length <= 4 &&
    widths.every((w) => Number.isInteger(w) && w >= 1 && w <= 9999) &&
    seen.size === processed.length &&
    seen.size === formats.length * widths.length;
  if (!complete) return null;
  const digest = createHash("sha256");
  for (const v of [...processed].sort((a, b) =>
    a.format === b.format ? a.width - b.width : a.format < b.format ? -1 : 1,
  ))
    digest.update(`${v.format}:${String(v.width)}:${v.hash}\n`);
  return { set: digest.digest("hex").slice(0, 16), formats, widths };
}
