import { assetLinks } from "@/lib/android-app";
import { env } from "@/server/env";

/**
 * Digital Asset Links (P5-04, PRODUCT §18): the Android app that may open this site full screen. Public and the same for
 * everyone; read per request, since one image runs in every environment. Google and Chrome fetch it without credentials
 * and refuse a redirect, so staging's Caddy lets this exact address past basic auth.
 */
export const dynamic = "force-dynamic";

export function GET(): Response {
  const { APP_ENV, ANDROID_CERT_FINGERPRINTS } = env();
  return Response.json(assetLinks(APP_ENV, ANDROID_CERT_FINGERPRINTS), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
