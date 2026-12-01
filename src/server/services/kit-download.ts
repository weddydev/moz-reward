import "server-only";
import { parseShopId } from "@/lib/brand";
import { isKitKind } from "@/lib/kit";
import { requireShopRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { ipLimit, limit, tooManyRequests, userKey } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/request";
import { errorResponse } from "./receipt-download";
import { kitDownloadUrl } from "./shop-kit";

/**
 * QR & NFC kit downloads (P2-06): `/api/shops/<shopId>/kit/<poster|tent>`. Per-IP limit → the caller's role in
 * that shop (owner or staff) → per-user limit → a 303 to a presigned GET for the shop's current file
 * (KIT_DOWNLOAD_EXPIRES_S, attachment, no-store). A file still being prepared sends the caller back to the kit
 * page, which shows that. Limits fail open: an authenticated read of the caller's own shop's print file.
 */
export const KIT_DOWNLOAD_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
} as const;

const NO_STORE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const notFound = (): Response =>
  Response.json(
    { error: { code: "NOT_FOUND", message: "We couldn't find that file." } },
    { status: 404, headers: NO_STORE },
  );

const seeOther = (location: string): Response =>
  new Response(null, { status: 303, headers: { Location: location, ...NO_STORE } });

export async function downloadKitFile(
  request: Request,
  rawShopId: string,
  kind: string,
): Promise<Response> {
  try {
    const ip = ipLimit("kit-pdf", clientIp(request.headers), KIT_DOWNLOAD_LIMITS.ip);
    if (ip) {
      const r = await limit({ ...ip, onError: "open" });
      if (!r.ok) return tooManyRequests(r);
    }
    const principal = await currentPrincipal();
    const shopId = parseShopId(rawShopId);
    if (!shopId) return notFound();
    const scope = await requireShopRole(shopId, ["owner", "staff"], principal);
    const perUser = await limit({
      key: userKey("kit-pdf", scope.userId),
      ...KIT_DOWNLOAD_LIMITS.user,
      onError: "open",
    });
    if (!perUser.ok) return tooManyRequests(perUser);
    if (!isKitKind(kind)) return notFound();
    const url = await kitDownloadUrl(scope, kind);
    return seeOther(url ?? new URL("/dashboard/kit", request.url).pathname);
  } catch (err) {
    if (isAppError(err)) return errorResponse(err);
    throw err;
  }
}
