import { getAuth } from "@/server/auth/auth";
import { maskPasskeyRefusal, PASSKEY_SIGN_IN_PATH } from "@/server/auth/passkey-sign-in";
import { isAllowedAuthRequest } from "@/server/auth/routes";
import { type AppError, isAppError } from "@/server/errors";
import { authRequestLimit } from "@/server/security/auth-limit";
import { readBody } from "@/server/security/body";

const BASE = "/api/auth";
/** The largest real body, a passkey registration, stays under 9 KB. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Better Auth behind a blanket per-IP limit and a reviewed allowlist (P0-19). Every request counts towards
 * the limit (unknown paths too, so probing isn't free); only the method + path pairs in
 * src/server/auth/routes.ts reach the library, anything else is a 404 here. The instance is resolved per
 * request so `next build` never needs runtime secrets (P0-14). A POST body is read here, up to MAX_BODY_BYTES (C-231).
 */
const handler = async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  const path = pathname.startsWith(`${BASE}/`) ? pathname.slice(BASE.length) : "";
  const limited = await authRequestLimit(request, path);
  if (limited) return limited;
  if (!isAllowedAuthRequest(request.method, path))
    return new Response("Not Found", { status: 404 });
  if (request.method !== "POST") return getAuth().handler(request);
  let body: Buffer<ArrayBuffer>;
  try {
    body = await readBody(request, MAX_BODY_BYTES);
  } catch (err) {
    if (isAppError(err)) return tooLarge(err);
    throw err;
  }
  const res = await getAuth().handler(withBody(request, body));
  return path === PASSKEY_SIGN_IN_PATH ? maskPasskeyRefusal(res) : res;
};

/**
 * The same POST for the library, with the body already read. It uses the URL, method, headers and body only. An empty
 * body is passed on as one, so the library's content-type and JSON checks answer as they do for the original request.
 */
function withBody(request: Request, body: Buffer<ArrayBuffer>): Request {
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  return new Request(request.url, { method: request.method, headers, body });
}

/** In Better Auth's error shape, so the auth client shows the message. */
function tooLarge(err: AppError): Response {
  return Response.json(
    { code: err.code, message: err.message },
    { status: err.status, headers: { "Cache-Control": "no-store" } },
  );
}

export { handler as GET, handler as POST };
