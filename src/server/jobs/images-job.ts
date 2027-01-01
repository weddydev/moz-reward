import "server-only";
import type { BannerSpec } from "@/lib/offers/banner-spec";
import type { TenantScope } from "@/server/authz/scope";
import { renderBannerPngs } from "@/server/images/banner-render";
import { processImageInThread } from "@/server/images/thread";
import { type ImageJobResult, runBannerJobWith, runImageJobWith } from "./images-pipeline";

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

/** P3-04: `images:offer-banner`, rendered in its own process, then the same image thread. */
export async function renderBanner(spec: BannerSpec, timeoutMs?: number): Promise<Buffer> {
  const [png] = await renderBannerPngs({ renders: [{ kind: "banner", spec }] }, timeoutMs);
  if (!png) throw new Error("banner render returned nothing");
  return png;
}

export function runBannerJob(
  payload: { uploadId: string },
  scope: TenantScope,
): Promise<ImageJobResult> {
  return runBannerJobWith(payload, scope, renderBanner, processImageInThread);
}
