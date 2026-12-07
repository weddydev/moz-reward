import "server-only";
/**
 * Test-only (APP_ENV=test): the image pipeline (`processImage`) loaded into the *web* process for the
 * `/api/test/*` endpoints that stand in for the worker (uploads, offer banners). Loading `process.ts` blocks every
 * libvips loader except JPEG/PNG/WebP, and libvips' block list is process-wide (KI-114). In the web process that
 * also blocks the SVG loader `next/og` rasterises share cards with (it uses sharp when installed), so after any
 * upload spec every share card would 500 "Input buffer contains unsupported image format" (KI-224, P3-D close).
 *
 * So this loads the pipeline once and unblocks the SVG buffer loader again: the web process's normal state for
 * `next/og`. Uploads still never reach an SVG decode: `processImage` checks the magic bytes (JPEG/PNG/WebP/HEIC
 * only) before any decode. Production is unaffected: there only the worker's image thread loads `process.ts`,
 * and the web process never does.
 */
import type * as ImagePipeline from "@/server/images/process";

type Pipeline = typeof ImagePipeline;

let loaded: Promise<Pipeline> | null = null;

export function testImagePipeline(): Promise<Pipeline> {
  loaded ??= (async () => {
    const pipeline = await import("@/server/images/process");
    const { default: sharp } = await import("sharp");
    sharp.unblock({ operation: ["VipsForeignLoadSvgBuffer"] });
    return pipeline;
  })();
  return loaded;
}
