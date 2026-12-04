import "server-only";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads";
import type { RenderInput } from "./banner-child";

/**
 * Starts the banner renderer (`banner-child.ts`) in its own process and reads its PNGs (P3-04 step C). Limits:
 * a hard time limit (killed past it), a small V8 heap, and at most 8 MB per PNG (the upload cap the pipeline
 * enforces again). Native (libvips) memory is bounded by the fixed 1600 × 900 output and the worker container's
 * `mem_limit`. Every failure is a `BannerRenderFailed` carrying the child's last error lines: the job retries it.
 */

export const BANNER_RENDER_TIMEOUT_MS = 30_000;
const HEAP_MB = 128;
const STDERR_TAIL = 2_000;

export class BannerRenderFailed extends Error {
  constructor(
    override readonly cause: "timeout" | "exit" | "output",
    detail = "",
  ) {
    super(`banner render ${cause}${detail ? `: ${detail}` : ""}`);
    this.name = "BannerRenderFailed";
  }
}

/**
 * The child's entry: the TypeScript file under tsx (dev, tests, `pnpm worker`), the bundled `banner-render.mjs`
 * beside `worker.mjs` in the image (every bundled module shares the bundle's import.meta.url), as `thread.ts`.
 */
function entry(): string[] {
  if (import.meta.url.endsWith(".ts")) {
    const hook = fileURLToPath(new URL("../../../scripts/server-only-hook.mjs", import.meta.url));
    return [
      "--import",
      "tsx",
      "--import",
      hook,
      fileURLToPath(new URL("./banner-child.ts", import.meta.url)),
    ];
  }
  return [fileURLToPath(new URL("./banner-render.mjs", import.meta.url))];
}

/** Splits the child's stdout into its length-prefixed PNGs. */
export function splitFrames(out: Buffer, expected: number): Buffer[] {
  const frames: Buffer[] = [];
  let at = 0;
  while (at < out.length) {
    if (at + 4 > out.length) throw new BannerRenderFailed("output");
    const len = out.readUInt32BE(at);
    if (len === 0 || len > MAX_UPLOAD_BYTES || at + 4 + len > out.length)
      throw new BannerRenderFailed("output");
    frames.push(out.subarray(at + 4, at + 4 + len));
    at += 4 + len;
  }
  if (frames.length !== expected) throw new BannerRenderFailed("output");
  return frames;
}

/** Renders each input (a banner spec, or a template's bare art) to a 1600 × 900 PNG. */
export function renderBannerPngs(
  input: RenderInput,
  timeoutMs = BANNER_RENDER_TIMEOUT_MS,
): Promise<Buffer[]> {
  const cap = input.renders.length * (MAX_UPLOAD_BYTES + 4);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${String(HEAP_MB)}`, ...entry()], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => {
        reject(new BannerRenderFailed("timeout", stderr.trim()));
      });
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) {
        child.kill("SIGKILL");
        finish(() => {
          reject(new BannerRenderFailed("output"));
        });
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr = (stderr + text).slice(-STDERR_TAIL);
    });
    child.on("error", () => {
      finish(() => {
        reject(new BannerRenderFailed("exit"));
      });
    });
    child.on("close", (code) => {
      finish(() => {
        if (code !== 0) {
          reject(new BannerRenderFailed("exit", stderr.trim()));
          return;
        }
        try {
          resolve(splitFrames(Buffer.concat(chunks), input.renders.length));
        } catch (err) {
          reject(err instanceof Error ? err : new BannerRenderFailed("output"));
        }
      });
    });
    child.stdin.on("error", () => {
      /* the close handler reports the exit */
    });
    child.stdin.end(JSON.stringify(input));
  });
}
