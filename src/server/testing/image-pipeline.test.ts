import { describe, expect, it } from "vitest";
import { shareCardInput } from "@/lib/share-cards";
import { renderCardPng } from "@/server/share-cards/render";

const card = (): ReturnType<typeof shareCardInput> =>
  shareCardInput("ingot", { shopName: "Brew & Bloom Café, Camden", ingotNumber: 3 });

// One file, in order: the module-level block list is the state under test (vitest isolates files, not tests).
describe("[P3-12] share cards still render in a test web process that has loaded the image pipeline (P3-D close, KI-224)", () => {
  it("loading process.ts alone blocks the SVG loader next/og rasterises with (the failure this guards)", async () => {
    await import("@/server/images/process");
    await expect(renderCardPng(card(), "portrait")).rejects.toThrow(/unsupported image format/);
  }, 20_000);

  it("testImagePipeline() gives the pipeline and leaves share cards rendering", async () => {
    const { testImagePipeline } = await import("./image-pipeline");
    const pipeline = await testImagePipeline();
    expect(typeof pipeline.processImage).toBe("function");
    const png = await renderCardPng(card(), "portrait");
    expect(png.byteLength).toBeGreaterThan(10_000);
  }, 20_000);

  it("the pipeline still refuses an SVG upload (magic bytes, before any decode)", async () => {
    const { testImagePipeline } = await import("./image-pipeline");
    const { processImage } = await testImagePipeline();
    const { ImageRejected } = await import("@/server/images/rejected");
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>',
    );
    await expect(processImage(svg, "image/png", "reward")).rejects.toBeInstanceOf(ImageRejected);
  }, 20_000);
});
