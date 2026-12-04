/**
 * The emailed links of P2-13 (account recovery confirm/cancel, the DSAR download) carry `#<id>.<token>` in the URL
 * fragment: no server, log or Referer ever sees it. The page reads it once, drops it from the address bar and
 * POSTs both as a form body. The shapes match what the routes accept (a UUID; 32 random bytes as base64url).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** Longer than any real fragment (36 + 1 + 43): anything beyond is not ours and is not parsed. */
const MAX_FRAGMENT = 100;

export type LinkFragment = { id: string; token: string };

/** `#<uuid>.<token>` (with or without the `#`) → its parts, the id lower-cased; anything else → null. */
export function parseLinkFragment(hash: string): LinkFragment | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw.length === 0 || raw.length > MAX_FRAGMENT) return null;
  const dot = raw.indexOf(".");
  if (dot < 0) return null;
  const id = raw.slice(0, dot);
  const token = raw.slice(dot + 1);
  if (!UUID.test(id) || !TOKEN.test(token)) return null;
  return { id: id.toLowerCase(), token };
}
