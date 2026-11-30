/**
 * The image thread (P2-05, security design check HIGH 1): one `worker_threads` Worker per image job runs the
 * decode and encodes, so a slow or hostile file can never block the worker's event loop (BullMQ locks, other
 * queues). `thread.ts` starts it with resource limits and terminates it at the hard time limit.
 * Bundled as `cli/image-thread.mjs` (scripts/bundle-cli.ts).
 */
import "server-only";
import { parentPort, workerData } from "node:worker_threads";
import { ImageRejected, processImage, type ImagePurpose, type UploadContentType } from "./process";

export type ThreadInput = { bytes: Uint8Array; declared: UploadContentType; purpose: ImagePurpose };
export type ThreadVariant = {
  format: "avif" | "webp";
  width: number;
  height: number;
  hash: string;
  body: Uint8Array;
};
export type ThreadOutput =
  | { ok: true; variants: ThreadVariant[] }
  | { ok: false; rejected: ImageRejected["reason"] }
  | { ok: false; error: string };

async function main(): Promise<void> {
  const port = parentPort;
  if (!port) return;
  const input = workerData as ThreadInput;
  let out: ThreadOutput;
  try {
    const { variants } = await processImage(
      Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength),
      input.declared,
      input.purpose,
    );
    out = {
      ok: true,
      variants: variants.map((v) => ({
        format: v.format,
        width: v.width,
        height: v.height,
        hash: v.hash,
        body: new Uint8Array(v.body.buffer, v.body.byteOffset, v.body.byteLength),
      })),
    };
  } catch (err) {
    // Only the typed reason crosses back: never raw libvips/libheif text (it can echo input bytes).
    out =
      err instanceof ImageRejected
        ? { ok: false, rejected: err.reason }
        : { ok: false, error: err instanceof Error ? err.name : "Error" };
  }
  port.postMessage(out);
}

void main();
