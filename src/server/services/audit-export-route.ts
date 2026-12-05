import "server-only";
import { requireAdminRole } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { env } from "@/server/env";
import { AppError, isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { FILE_CSP } from "@/server/security/headers";
import { clientIp } from "@/server/security/request";
import { exportAuditCsv } from "./audit-log";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const RETURN_PATH = "/admin/audit";
const MAX_FORM_BYTES = 2048;
const FILTER_KEYS = ["actor", "action", "entity", "entityId", "from", "to"] as const;

export type AuditExportRefusal = "denied" | "stepup" | "limited" | "unavailable" | "range" | "rows";

/**
 * Only a same-origin POST may export (design check LOW 5): the `Origin` header must be present and be the app's own
 * origin, and `Sec-Fetch-Site`, when the browser sends it, must say `same-origin` (a sibling subdomain is refused).
 */
export function assertExportOrigin(request: Request): void {
  const appOrigin = new URL(env().APP_URL).origin;
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== appOrigin || (site !== null && site !== "same-origin")) {
    throw new AppError("FORBIDDEN", "This request was blocked for your security.");
  }
}

/** Back to the Audit log with a short reason the page turns into a message (filters kept, nothing typed). */
function backToPage(reason: AuditExportRefusal, query: URLSearchParams): Response {
  const url = new URL(RETURN_PATH, env().APP_URL);
  for (const key of FILTER_KEYS) {
    const v = query.get(key);
    if (v) url.searchParams.set(key, v.slice(0, 80));
  }
  url.searchParams.set("export", reason);
  return new Response(null, { status: 303, headers: { Location: url.toString(), ...NO_STORE } });
}

export function refusalFor(err: AppError): AuditExportRefusal {
  if (err.code === "RATE_LIMITED") return "limited";
  if (err.code === "UNAVAILABLE") return "unavailable";
  if (err.code === "MFA_REQUIRED" || err.code === "REAUTH_REQUIRED") return "stepup";
  if (err.code === "VALIDATION") return err.message.includes("rows") ? "rows" : "range";
  return "denied";
}

async function readForm(request: Request): Promise<URLSearchParams> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_FORM_BYTES) {
    throw new AppError("PAYLOAD_TOO_LARGE");
  }
  const text = await request.text();
  if (text.length > MAX_FORM_BYTES) throw new AppError("PAYLOAD_TOO_LARGE");
  return new URLSearchParams(text);
}

/**
 * `POST /api/admin/audit/export` (P2-15 plan §3): the owner's audit CSV for the filters in an urlencoded form body.
 * Order: same-origin (before any query) → admin owner (MFA session, IP allowlist) → the service (92 days, 5 an hour,
 * step-up bound to the filters, 100,000 rows, audit row) → the CSV streamed as an attachment, `no-store`. A refusal
 * after the origin check goes back to the page with a reason; a cross-site request gets a bare 403.
 */
export async function auditExportRoute(request: Request): Promise<Response> {
  try {
    assertExportOrigin(request);
  } catch {
    return Response.json(
      { error: { code: "FORBIDDEN", message: "This request was blocked for your security." } },
      { status: 403, headers: NO_STORE },
    );
  }
  let form = new URLSearchParams();
  try {
    const principal = await currentPrincipal();
    if (!principal) throw new AppError("UNAUTHENTICATED");
    const scope = await requireAdminRole(["owner"], principal);
    form = await readForm(request);
    const params = Object.fromEntries(FILTER_KEYS.map((k) => [k, form.get(k) ?? undefined]));
    const file = await exportAuditCsv(scope, {
      params,
      sessionId: principal.sessionId,
      ip: clientIp(request.headers),
    });
    return new Response(file.body, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.fileName}"`,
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
      return backToPage(refusalFor(err), form);
    }
    log().error({ err }, "audit export failed");
    throw err;
  }
}
