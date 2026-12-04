/**
 * The banner renderer's own process (P3-04 step C; DECISIONS 4 Dec "P3-04 step C"). It turns banner specs into
 * 1600 × 900 PNGs: the SVG of `bannerSvg` (template art + glyph outlines) rasterised by libvips' SVG loader.
 *
 * Why a child process: the worker blocks every libvips loader but JPEG/PNG/WebP for its whole process (P2-05
 * security design check: `process.ts`), and libvips' block list is process-wide, so the SVG loader can't be
 * opened for one thread. Here it is the *only* loader allowed, and its input is markup this code builds from a
 * re-validated spec: template art from `banner-templates.ts`, glyph outlines looked up by character, numbers,
 * and the template's own colour. Nothing the shop typed is ever markup. The parent (`banner-render.ts`) caps
 * time, heap and output size, then the PNG goes through the normal image pipeline (re-decoded as a PNG).
 *
 * Protocol: stdin is `{ "renders": [Render, …] }` (at most 32); stdout is, per render, a 4-byte big-endian length
 * then the PNG. Any failure exits non-zero with a one-line reason on stderr (never input text).
 * Bundled as `cli/banner-render.mjs` (scripts/bundle-cli.ts).
 */
import "server-only";
import sharp from "sharp";
import { z } from "zod";
import { isDirectRun } from "@/lib/is-direct-run";
import GLYPHS from "@/lib/offers/banner-glyphs.json";
import { BANNER_SPEC } from "@/lib/offers/banner-spec";
import { bannerArtSvg, bannerSvg } from "@/lib/offers/banner-svg";
import { BANNER_TEMPLATE_IDS } from "@/lib/offers/banner-templates";

export const RENDER_BATCH_MAX = 32;

/** A banner, or (tests: contrast and safe-area checks) a template's bare art. */
export const RENDER_INPUT = z
  .object({
    renders: z
      .array(
        z.union([
          z.object({ kind: z.literal("banner"), spec: BANNER_SPEC }).strict(),
          z.object({ kind: z.literal("art"), template: z.enum(BANNER_TEMPLATE_IDS) }).strict(),
        ]),
      )
      .min(1)
      .max(RENDER_BATCH_MAX),
  })
  .strict();
export type RenderInput = z.input<typeof RENDER_INPUT>;

const STDIN_MAX = 256 * 1024;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > STDIN_MAX) throw new Error("input too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  sharp.block({ operation: ["VipsForeignLoad"] });
  sharp.unblock({ operation: ["VipsForeignLoadSvgBuffer"] });
  sharp.cache(false);
  sharp.concurrency(1);
  const parsed = RENDER_INPUT.safeParse(JSON.parse(await readStdin()));
  if (!parsed.success) throw new Error("invalid render input");
  const glyphs = GLYPHS;
  for (const r of parsed.data.renders) {
    const svg = r.kind === "banner" ? bannerSvg(r.spec, glyphs).svg : bannerArtSvg(r.template);
    const png = await sharp(Buffer.from(svg), {
      density: 72,
      limitInputPixels: 1600 * 900,
      // Set, never left to the defaults (ENGINEERING §14): no huge-SVG mode, and any decode error fails the render.
      unlimited: false,
      failOn: "error",
    })
      .timeout({ seconds: 20 })
      .png({ compressionLevel: 6, adaptiveFiltering: true })
      .toBuffer();
    const head = Buffer.alloc(4);
    head.writeUInt32BE(png.length);
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(Buffer.concat([head, png]), (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: unknown) => {
    process.stderr.write(`banner render failed: ${err instanceof Error ? err.message : "error"}\n`);
    process.exit(1);
  });
}
