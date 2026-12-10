import "server-only";
import sharp from "sharp";

/**
 * A banner's SVG (`bannerSvg` / `bannerArtSvg`) rasterised to its 1600 × 900 PNG by libvips' SVG loader: the one
 * raster step of the banner renderer (`banner-child.ts`), shared with the E2E stand-in for the worker's banner job
 * (`src/server/testing/offers.ts`) so the test build shows the same image (P3-14 Demo 4). The caller must have the
 * SVG buffer loader allowed (the child allows only it; the test web process unblocks it, KI-224).
 */
export function rasteriseBanner(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), {
    density: 72,
    limitInputPixels: 1600 * 900,
    // Set, never left to the defaults (ENGINEERING §14): no huge-SVG mode, and any decode error fails the render.
    unlimited: false,
    failOn: "error",
  })
    .timeout({ seconds: 20 })
    .png({ compressionLevel: 6, adaptiveFiltering: true })
    .toBuffer();
}
