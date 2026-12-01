import "server-only";
import type { TenantScope } from "@/server/authz/scope";
import { processImageInThread } from "@/server/images/thread";
import { type ImageJobResult, runImageJobWith } from "./images-pipeline";

/**
 * `images:process` (P2-05, SECURITY §8, ARCHITECTURE §8) in the worker: the pipeline in `images-pipeline.ts`, with
 * the image decoded and re-encoded in the isolated image thread. The sweep and the rest live there too.
 */
export * from "./images-pipeline";

export function runImageJob(
  payload: { uploadId: string },
  scope: TenantScope,
): Promise<ImageJobResult> {
  return runImageJobWith(payload, scope, processImageInThread);
}
