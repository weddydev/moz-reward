import "server-only";
import { parseShopId } from "@/lib/brand";
import { variantPrefixOf } from "@/lib/uploads";
import { requireShopRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { privateStorage } from "@/server/integrations/storage";
import { readTeamReceiptPhoto, type UploadRecord } from "@/server/repos/uploads";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { DOWNLOAD_LIMITS, errorResponse } from "./receipt-download";

/**
 * C-96 (P2-05): a receipt's photo for the shop's team (`/api/shops/<shopId>/receipts/<id>/photo`). Receipt photos
 * stay in the private bucket (never the CDN): the app streams the processed image after authorising the caller
 * (owner or staff of that shop) and reading the receipt in their scope. Same limits and 404s as the receipt PDF:
 * a receipt that doesn't exist, isn't this shop's, has no photo or a malformed id gets one answer.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PHOTO_NOT_READY_RETRY_SEC = 10;

const noStore = { "Cache-Control": "private, no-store" };
const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that photo." } },
    { status: 404, headers: noStore },
  );
const notReady = (): Response =>
  Response.json(
    { error: { code: "NOT_READY", message: "The photo is still being prepared." } },
    {
      status: 404,
      headers: { ...noStore, "Retry-After": String(PHOTO_NOT_READY_RETRY_SEC) },
    },
  );

/**
 * The largest variant in the caller's best format (AVIF when the browser says it takes it), and only a key under
 * this upload's own prefix: a stored key that points anywhere else is never followed.
 */
export function pickPhotoVariant(
  photo: Pick<UploadRecord, "id" | "shopId" | "purpose" | "variants">,
  accept: string | null,
): { key: string; type: "image/avif" | "image/webp" } | null {
  const prefix = variantPrefixOf(photo);
  const usable = (photo.variants ?? []).filter((v) => v.key.startsWith(prefix));
  const avif = /\bimage\/avif\b/i.test(accept ?? "");
  const order = avif ? (["avif", "webp"] as const) : (["webp"] as const);
  for (const format of order) {
    const best = usable.filter((v) => v.format === format).sort((a, b) => b.width - a.width)[0];
    if (best) return { key: best.key, type: `image/${format}` };
  }
  return null;
}

export async function downloadReceiptPhoto(
  request: Request,
  shopIdParam: string,
  receiptId: string,
): Promise<Response> {
  try {
    const ip = ipLimit("receipt-photo", clientIp(request.headers), DOWNLOAD_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const shopId = parseShopId(shopIdParam);
    if (!shopId) return notFound();
    const scope = await requireShopRole(shopId, ["owner", "staff"], await currentPrincipal());
    const perUser = await limit({
      key: userKey("receipt-photo", scope.userId),
      ...DOWNLOAD_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);

    if (!UUID.test(receiptId)) return notFound();
    const photo = await readTeamReceiptPhoto(scope, receiptId.toLowerCase());
    if (!photo) return notFound();
    if (photo.status === "submitted") return notReady();
    if (photo.status !== "ready") return notFound();
    const pick = pickPhotoVariant(photo, request.headers.get("accept"));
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
