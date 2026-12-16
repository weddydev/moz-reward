import { securityTxt } from "@/lib/security-txt";
import { env } from "@/server/env";

// Read per request: the file depends on the runtime environment, never baked in at build time.
export const dynamic = "force-dynamic";

/**
 * `GET /.well-known/security.txt` (RFC 9116; P5-07 criterion 12): production only. Staging sits behind basic auth and
 * local/test have no security contact, so they answer 404 like any unknown path.
 */
export function GET(): Response {
  const e = env();
  if (e.APP_ENV !== "production" || !e.SECURITY_CONTACT || !e.SECURITY_TXT_EXPIRES)
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  return new Response(
    securityTxt({
      contact: e.SECURITY_CONTACT,
      expires: e.SECURITY_TXT_EXPIRES,
      appUrl: e.APP_URL,
    }),
    {
      status: 200,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=86400",
      },
    },
  );
}
