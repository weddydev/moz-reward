import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ImageRejected } from "./process";
import { ImageThreadFailed, processImageInThread } from "./thread";

const jpeg = (): Promise<Buffer> =>
  sharp({ create: { width: 300, height: 200, channels: 3, background: "#c08a2b" } })
    .jpeg()
    .toBuffer();

describe("[P2-05] image thread", () => {
  it("processes an image off the main thread and returns its variants", async () => {
    const variants = await processImageInThread(await jpeg(), "image/jpeg", "gallery");
    expect(variants.map((v) => `${v.format}:${v.width}`).sort()).toEqual(["avif:300", "webp:300"]);
    expect(Buffer.from(variants[1]!.body).subarray(0, 4).toString("ascii")).toBe("RIFF");
  }, 30_000);

  it("a refused file comes back as the typed reason only", async () => {
    await expect(
      processImageInThread(Buffer.from("<svg/>"), "image/png", "gallery"),
    ).rejects.toEqual(new ImageRejected("type_mismatch"));
  }, 30_000);

  it("HEIC decodes inside the thread", async () => {
    const heic = readFileSync("tests/fixtures/images/sample.heic");
    const variants = await processImageInThread(heic, "image/heic", "reward");
    // The 96×64 sample, centre-cropped square for a reward picture (C-61), never upscaled.
    expect(variants.some((v) => v.format === "webp" && v.width === 64 && v.height === 64)).toBe(
      true,
    );
  }, 30_000);

  it("a job past the hard time limit is terminated, and the main thread was never blocked", async () => {
    let ticks = 0;
    const tick = setInterval(() => ticks++, 5);
    const started = Date.now();
    const err = await processImageInThread(await jpeg(), "image/jpeg", "cover", 50).catch(
      (e: unknown) => e,
    );
    clearInterval(tick);
    expect(err).toEqual(new ImageThreadFailed("timeout"));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(ticks).toBeGreaterThan(3);
  }, 30_000);
});
