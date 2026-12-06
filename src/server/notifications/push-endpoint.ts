import "server-only";
import { z } from "zod";

/**
 * Push subscription checks (P3-07, security design MUST 2; no SSRF). One function decides whether an endpoint may be
 * stored and, again, whether the worker may POST to it (a row written before a rule change, or by hand, is re-checked
 * at send). Only the browsers' push services are reachable: FCM (Chrome, Edge, Android), Mozilla, Apple and the
 * Windows notification service's regional hosts. The endpoint must already be in the URL parser's canonical form, so
 * upper case, a trailing dot, a default port spelled out, user info, IP literals and IDN lookalikes are all refused
 * rather than normalised into something else.
 */
export const PUSH_ENDPOINT_MAX = 1024;

const PUSH_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
/** Windows push uses regional hosts (`db5p.notify.windows.com`, `wns2-par02p.notify.windows.com`): one label only. */
const WINDOWS_HOST = /^[a-z0-9-]+\.notify\.windows\.com$/;

export function pushEndpointAllowed(endpoint: string): boolean {
  if (endpoint.length === 0 || endpoint.length > PUSH_ENDPOINT_MAX) return false;
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.href !== endpoint) return false; // not canonical: case, default port, dot segments, IDN, encoding
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  if (url.port !== "" || url.hostname.endsWith(".")) return false;
  if (url.pathname === "/" || url.hash !== "") return false;
  return PUSH_HOSTS.has(url.hostname) || WINDOWS_HOST.test(url.hostname);
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** Strict unpadded base64url (as `PushSubscription.toJSON()` gives it) of exactly `length` bytes. */
function base64UrlBytes(value: string, length: number): Buffer | null {
  if (!BASE64URL.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value ? bytes : null;
}

/** The browser's subscription as the client sends it (`endpoint` + `keys` from `toJSON()`, nothing else). */
export const pushSubscriptionInput = z
  .object({
    endpoint: z
      .string()
      .max(PUSH_ENDPOINT_MAX)
      .refine(pushEndpointAllowed, "Push isn't available from this browser's push service."),
    keys: z
      .object({
        // The browser's P-256 public key: a 65-byte uncompressed point.
        p256dh: z
          .string()
          .max(100)
          .refine((v) => base64UrlBytes(v, 65)?.[0] === 0x04, "invalid key"),
        // The 16-byte authentication secret.
        auth: z
          .string()
          .max(30)
          .refine((v) => base64UrlBytes(v, 16) !== null, "invalid key"),
      })
      .strict(),
  })
  .strict();
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInput>;

/**
 * What `subscribePush` takes: a press sends the subscription alone (it may move this browser's endpoint from another
 * account, MUST 6); a signed-in load sends `rebind: true` (only the caller's own row is re-bound, never moved or
 * created), plus `previousEndpoint` when the browser just replaced a subscription made with an older key (MUST 1).
 */
export const pushSubscribeInput = z
  .object({
    ...pushSubscriptionInput.shape,
    rebind: z.literal(true).optional(),
    previousEndpoint: z.string().min(1).max(PUSH_ENDPOINT_MAX).optional(),
  })
  .strict()
  .refine((v) => v.previousEndpoint === undefined || v.rebind === true, {
    message: "previousEndpoint is only for a re-bind",
    path: ["previousEndpoint"],
  });
export type PushSubscribeInput = z.infer<typeof pushSubscribeInput>;

/** The endpoint's host, the only part of it a DSAR export or a log may show (MUST 5). */
export function pushEndpointHost(endpoint: string): string | null {
  return URL.canParse(endpoint) ? new URL(endpoint).hostname : null;
}
