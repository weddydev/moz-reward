import "server-only";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { readModerationPhoto } from "@/server/repos/moderation-queue";
import { FILE_CSP } from "@/server/security/headers";
import { limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { pickPreviewVariant } from "./listing-photo-preview";
import { errorResponse } from "./receipt-download";

/**
 * P4-04 step F (plan §4.2): a moderator's view of one listing photo, `GET /api/admin/moderation/photo?uploadId=…`.
 * Listing photos live in the private bucket and reach the CDN only while their listing is live, so a held or removed
 * listing's photos are streamed from there: admin Owner or Moderator (the route table and RLS
 * `uploads_moderation_read`), a ready, unreleased upload on a listing, only a key under the upload's own prefix, never
 * cached. The review page that shows it is the audited read. Anyone else, a malformed or unknown id: one 404.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A review page shows up to 10 photos: generous, open when Redis is down (it reads only). */
export const MODERATION_PHOTO_LIMIT = { max: 300, windowSec: 60 } as const;

const noStore = { "Cache-Control": "private, no-store" };
const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that photo." } },
    { status: 404, headers: noStore },
  );

export async function streamModerationPhoto(request: Request): Promise<Response> {
  try {
    const scope = await requireAdminRole(["owner", "moderator"], await currentPrincipal());
    const r = await limit({
      key: userKey("moderation-photo", scope.userId),
      ...MODERATION_PHOTO_LIMIT,
      onError: "open",
    });
    if (!r.ok) return tooManyRequests(r);
    const uploadId = new URL(request.url).searchParams.get("uploadId") ?? "";
    if (!UUID.test(uploadId)) return notFound();
    const photo = await readModerationPhoto(scope, uploadId.toLowerCase());
    if (!photo) return notFound();
    const pick = pickPreviewVariant(photo.id, photo.variants, request.headers.get("accept"));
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
