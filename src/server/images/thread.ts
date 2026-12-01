import "server-only";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { ImageRejected } from "./rejected";
import type { ImagePurpose, UploadContentType } from "./process";
import type { ThreadInput, ThreadOutput, ThreadVariant } from "./thread-entry";

/** Hard limit for one image (decode + every encode); libvips' own 30 s timeout per pipeline fires first. */
export const IMAGE_THREAD_TIMEOUT_MS = 90_000;
/** V8 heap caps for the thread; pixel buffers live outside the heap and are bounded by the pixel limit. */
const RESOURCE_LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 48 } as const;

export class ImageThreadFailed extends Error {
  constructor(override readonly cause: "timeout" | "crashed" | "error") {
    super(`image thread ${cause}`);
    this.name = "ImageThreadFailed";
  }
}

/**
 * The thread's entry: the TypeScript file under tsx (dev, tests, `pnpm worker`), the bundled `image-thread.mjs`
 * beside `worker.mjs` in the image (every bundled module shares the bundle's import.meta.url).
 */
function entry(): { url: URL; execArgv: string[] } {
  if (import.meta.url.endsWith(".ts")) {
    const hook = fileURLToPath(new URL("../../../scripts/server-only-hook.mjs", import.meta.url));
    return {
      url: new URL("./thread-entry.ts", import.meta.url),
      execArgv: ["--import", "tsx", "--import", hook],
    };
  }
  return { url: new URL("./image-thread.mjs", import.meta.url), execArgv: [] };
}

/**
 * Runs one image through the pipeline in a fresh thread. Resolves with the variants, throws `ImageRejected`
 * for a file the pipeline refuses (never retried) or `ImageThreadFailed` (timeout, crash: retried by the job).
 */
export function processImageInThread(
  bytes: Buffer,
  declared: UploadContentType,
  purpose: ImagePurpose,
  timeoutMs = IMAGE_THREAD_TIMEOUT_MS,
): Promise<ThreadVariant[]> {
  const { url, execArgv } = entry();
  const input: ThreadInput = { bytes: new Uint8Array(bytes), declared, purpose };
  return new Promise((resolve, reject) => {
    const worker = new Worker(url, {
      workerData: input,
      execArgv,
      resourceLimits: RESOURCE_LIMITS,
      stdout: false,
      stderr: false,
    });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(new ImageThreadFailed("timeout"));
      });
    }, timeoutMs);
    worker.once("message", (out: ThreadOutput) => {
      finish(() => {
        if (out.ok) resolve(out.variants);
        else if ("rejected" in out) reject(new ImageRejected(out.rejected));
        else reject(new ImageThreadFailed("error"));
      });
    });
    worker.once("error", () => {
      finish(() => {
        reject(new ImageThreadFailed("crashed"));
      });
    });
    worker.once("exit", () => {
      finish(() => {
        reject(new ImageThreadFailed("crashed"));
      });
    });
  });
}
