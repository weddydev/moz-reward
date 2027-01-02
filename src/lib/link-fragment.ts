import "./link-fragment-prepaint"; // declares window.__mozLink
import { namesPagePart } from "./names-page-part";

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

/**
 * The fragment of the emailed link the page came with, "" without one: the address's, or, when the skip link was used
 * before the page was ready and `#main` took its place, the one the <head> script kept (`EARLY_LINK_SCRIPT`). Changes
 * nothing, so it may run in a render; `takeLinkFragment` then lets go of both. Browser only.
 */
export function readLinkFragment(): string {
  const { hash } = window.location;
  return hash && !namesPagePart(hash) ? hash : (window.__mozLink ?? "");
}

/**
 * Takes the link's fragment out of the address bar, twice (KI-282): at once, under this entry's own state, which Next's
 * router doesn't notice; then, once the router listens (its effects run after the page's), as a change of address it
 * does notice. It holds its own copy of the address from the load, token included, and would write that back with its
 * next update, such as a refresh. The skip link's `#main` stays. Nothing else holds the link after this.
 */
function dropFragment(): void {
  delete window.__mozLink;
  const { pathname, search, hash } = window.location;
  const clean = `${pathname}${search}${namesPagePart(hash) ? hash : ""}`;
  window.history.replaceState(window.history.state, "", clean);
  queueMicrotask(() => {
    const now = window.location;
    if (now.pathname + now.search + now.hash !== clean) return;
    window.history.replaceState(null, "", clean);
  });
}

/**
 * For a page behind an emailed link, in an effect once it has read its own fragment: drops that from the address bar,
 * and hands over the fragment of each later link opened in the same tab, which changes it without a load. A link to a
 * part of the page (the skip link) is no such link. The event's address is read, not the bar's, which may have moved on
 * by the time the event arrives. Returns the clean-up. Browser only.
 */
export function takeLinkFragment(onAnother: (hash: string) => void): () => void {
  if (window.location.hash || window.__mozLink) dropFragment();
  const onHash = (e: HashChangeEvent): void => {
    const { hash } = new URL(e.newURL);
    if (!hash || namesPagePart(hash)) return;
    onAnother(hash);
    dropFragment();
  };
  window.addEventListener("hashchange", onHash);
  return () => {
    window.removeEventListener("hashchange", onHash);
  };
}
