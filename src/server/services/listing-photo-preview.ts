import "server-only";
import { type UploadVariant, variantPrefixOf } from "@/lib/uploads";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { readUpload } from "@/server/repos/uploads";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { requireMarketplaceCustomer } from "./marketplace-gate";
import { errorResponse } from "./receipt-download";

/**
 * P4-01 step G2 (plan §9 MUST 6): the owner's own view of one of their listing photos,
 * `GET /api/market/uploads/preview?uploadId=…`. Listing photos are processed into the private bucket and copied to
 * the CDN only while their listing is live, so the sell form, My listings and a listing waiting for review show the
 * seller their photo through this route: the `marketplace` flag, a customer account, the caller's own ready,
 * unreleased `listing` upload (the app filter and RLS `uploads_owner_*`), then the variant streamed from the private
 * bucket, never cached and never followed outside the upload's own prefix. Anyone else's id, a malformed id, an
 * unfinished or released upload: one 404.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page of My listings asks for one thumbnail per listing: generous, open when Redis is down (it reads only). */
export const PREVIEW_LIMITS = {
  ip: { max: 600, windowSec: 60 },
  user: { max: 240, windowSec: 60 },
} as const;

/** Thumbnails and the form's slots are small: the narrowest variant at least this wide, else the widest. */
export const PREVIEW_MIN_WIDTH = 640;

const noStore = { "Cache-Control": "private, no-store" };
const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that photo." } },
    { status: 404, headers: noStore },
  );

/**
 * The variant to stream: AVIF when the browser takes it, else WebP; the narrowest at least `PREVIEW_MIN_WIDTH` wide
 * (else the widest); only a key under this upload's own private prefix. Exported for tests.
 */
export function pickPreviewVariant(
  uploadId: string,
  variants: readonly UploadVariant[],
  accept: string | null,
): { key: string; type: "image/avif" | "image/webp" } | null {
  const prefix = variantPrefixOf({ id: uploadId, purpose: "listing", shopId: null });
  const usable = variants.filter((v) => v.key.startsWith(prefix));
  const order = /\bimage\/avif\b/i.test(accept ?? "")
    ? (["avif", "webp"] as const)
    : (["webp"] as const);
  for (const format of order) {
    const ofFormat = usable.filter((v) => v.format === format).sort((a, b) => a.width - b.width);
    const best = ofFormat.find((v) => v.width >= PREVIEW_MIN_WIDTH) ?? ofFormat.at(-1);
    if (best) return { key: best.key, type: `image/${format}` };
  }
  return null;
}

export async function streamListingPhotoPreview(request: Request): Promise<Response> {
  try {
    const ip = ipLimit("listing-preview", clientIp(request.headers), PREVIEW_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const scope = await requireMarketplaceCustomer(
      await currentPrincipal(),
      "market.uploads.preview",
    );
    const perUser = await limit({
      key: userKey("listing-preview", scope.userId),
      ...PREVIEW_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);

    const uploadId = new URL(request.url).searchParams.get("uploadId") ?? "";
    if (!UUID.test(uploadId)) return notFound();
    const photo = await readUpload(scope, uploadId.toLowerCase());
    if (!photo || photo.purpose !== "listing" || photo.status !== "ready" || photo.releasedAt)
      return notFound();
    const pick = pickPreviewVariant(photo.id, photo.variants ?? [], request.headers.get("accept"));
    const stored = pick ? await privateStorage.get(pick.key) : null;
    if (!pick || !stored || stored.body.length === 0) return notFound();
    return new Response(new Uint8Array(stored.body), {
      status: 200,
      headers: {
        "Content-Type": pick.type,
        "Content-Disposition": "inline",
        "Content-Length": String(stored.body.length),
        ...noStore,
        Vary: "Accept",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": FILE_CSP,
      },
    });
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
