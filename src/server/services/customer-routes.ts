import "server-only";
import { z } from "zod";
import { parseShopId } from "@/lib/brand";
import { defineRoute } from "@/server/actionTemplate";
import { requireShopRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { env } from "@/server/env";
import { AppError, isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { FILE_CSP } from "@/server/security/headers";
import { ipLimit, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { downloadCustomerExport } from "./customer-export";
import { type RevealedPhone, revealMemberPhone } from "./customers";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * `POST /api/customers/phone` (P2-03): reveals one member's phone number to the owner, or to staff the owner
 * allowed. A route rather than an action so the answer carries `no-store`. JSON `{ shopId, membershipId }`; the
 * service limits, logs (`phone_reveals`) and opens the number.
 */
export const revealPhoneRoute = defineRoute({
  name: "customers.reveal-phone",
  input: z
    .object({
      shopId: z.uuid().transform((id) => id.toLowerCase()),
      membershipId: z.uuid().transform((id) => id.toLowerCase()),
    })
    .strict(),
  authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner", "staff"], p),
  maxBodyBytes: 256,
  headers: NO_STORE,
  handler: (input, scope): Promise<RevealedPhone> => revealMemberPhone(scope, input.membershipId),
});

/** Per-IP and per-user download limits (the receipt download's numbers), failing closed: this is a bulk export. */
export const EXPORT_DOWNLOAD_LIMITS = {
  ip: { max: 120, windowSec: 60 },
  user: { max: 30, windowSec: 60 },
} as const;

const RETURN_PATH = "/dashboard/customers";

/** Back to the Customers page with a short reason the page turns into a message (no detail in the URL). */
function backToPage(reason: "expired" | "unavailable" | "limited" | "denied"): Response {
  const url = new URL(RETURN_PATH, env().APP_URL);
  url.searchParams.set("export", reason);
  return new Response(null, { status: 303, headers: { Location: url.toString(), ...NO_STORE } });
}

function reasonFor(err: AppError): "expired" | "unavailable" | "limited" | "denied" {
  if (err.code === "RATE_LIMITED") return "limited";
  if (err.code === "UNAVAILABLE") return "unavailable";
  if (err.code === "NOT_FOUND" || err.code === "VALIDATION") return "expired";
  return "denied";
}

const MAX_FORM_BYTES = 1024;

async function readForm(request: Request): Promise<{ shopId: string; token: string }> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES)
    throw new AppError("PAYLOAD_TOO_LARGE");
  const text = await request.text();
  if (text.length > MAX_FORM_BYTES) throw new AppError("PAYLOAD_TOO_LARGE");
  const form = new URLSearchParams(text);
  return { shopId: form.get("shopId") ?? "", token: form.get("token") ?? "" };
}

/**
 * `POST /api/customers/export` (P2-03): the CSV for a one-time token, sent as an urlencoded form body (never a
 * URL, so it can't land in history, logs or a Referer). Order: Origin check → per-IP limit → owner of the shop
 * → per-user limit → token used up → file streamed as an attachment, `no-store`. Any refusal goes back to the
 * Customers page with a reason; the browser never shows an error body for a download.
 */
export async function downloadExportRoute(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const ip = clientIp(request.headers);
    const perIp = ipLimit("customer-export-dl", ip, EXPORT_DOWNLOAD_LIMITS.ip);
    if (perIp) await limitOrThrow({ ...perIp, onError: "closed" });
    const { shopId: rawShop, token } = await readForm(request);
    const shopId = parseShopId(rawShop.toLowerCase());
    if (!shopId) return backToPage("expired");
    const principal = await currentPrincipal();
    if (!principal) throw new AppError("UNAUTHENTICATED");
    const scope = await requireShopRole(shopId, ["owner"], principal);
    await limitOrThrow({
      key: userKey("customer-export-dl", scope.userId),
      ...EXPORT_DOWNLOAD_LIMITS.user,
      onError: "closed",
    });
    const file = await downloadCustomerExport(scope, token, ip);
    return new Response(new Uint8Array(file.body), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.fileName}"`,
        "Content-Length": String(file.body.length),
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": FILE_CSP,
        ...NO_STORE,
      },
    });
  } catch (err) {
    if (isAppError(err)) {
      if (err.code === "UNAUTHENTICATED") {
        return Response.json(
          { error: { code: err.code, message: err.message } },
          { status: 401, headers: NO_STORE },
        );
      }
      return backToPage(reasonFor(err));
    }
    log().error({ err }, "customer export download failed");
    throw err;
  }
}
