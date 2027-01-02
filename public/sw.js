// @ts-check
/// <reference lib="webworker" />
/**
 * Moz Rewards service worker (P1-14; P3-07 push; P5-02 caches and updates, plan docs/plans/p5-02.md).
 *
 *  1. The offline shell: the public `/offline` page (fetched signed out, so its HTML holds no account data) with the
 *     `/_next/static/` files it names, the manifest and its icons. Built whole or not at all.
 *  2. Two named snapshots of the signed-in customer, and nothing else from `/api/`: the member card and the Wallet.
 *     One copy each, a day at most, dropped at sign-out, on a 401 and when another account signs in. A response that
 *     left the server before a sign-out, or belongs to another account, is never stored; and a copy the phone refused
 *     to delete is never served to anyone but its owner (P5-14; `servable` says what a worker just started can't know).
 *  3. Public shop photos of our own origin: shown from the cache, refreshed behind it, at most IMAGE_LIMIT.
 *  4. Page navigations: network first, never stored; no network → the shell.
 *  5. Web Push (P3-07): every push shows one notification (a generic one when the message is unreadable), with our
 *     own fixed icons, `tag` = the notification id (a re-sent push replaces, never doubles). No image or action URL is
 *     ever taken from a message. A click opens the message's path only when it resolves to this origin
 *     (`clickTarget`), else the inbox. "signed-out" also ends this browser's push subscription, and
 *     notifications still showing are closed whenever a person is forgotten (P5-14).
 *  6. Updates: a new version waits until the customer taps "Update available" ("apply-update"; PRODUCT §18). A tab that
 *     may have missed its arrival asks the running version ("find-update"), and the new one introduces itself (KI-502).
 * Nothing else is cached or intercepted: only same-origin GETs are looked at, never a POST (server actions, forms).
 *
 * Kill switch and urgent releases: RUNBOOK §19.
 */
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

/** Only for a security fix that can't wait for a tap: true makes this version take over at once (RUNBOOK §19). */
const URGENT_RELEASE = false;

const SHELL_CACHE = "moz-shell-v2";
/** An install builds its shell here; it replaces SHELL_CACHE when the version takes over. */
const NEXT_SHELL_CACHE = "moz-shell-next";
const CARD_CACHE = "moz-card-token";
const WALLET_CACHE = "moz-wallet-snapshot";
const IMAGE_CACHE = "moz-images-v1";
const CARD_URL = "/api/me/member-qr";
const WALLET_URL = "/api/me/wallet-snapshot";
/** The only `/api/` responses ever kept: URL → its cache. */
const SNAPSHOTS = new Map([
  [CARD_URL, CARD_CACHE],
  [WALLET_URL, WALLET_CACHE],
]);
/** What belongs to a person: gone at sign-out (the photos show which shops someone uses). */
const PERSONAL_CACHES = [CARD_CACHE, WALLET_CACHE, IMAGE_CACHE];
const IMAGE_LIMIT = 60;
const PUBLIC_PHOTO = /^\/demo\/shops\/[a-z0-9-]+\.(?:jpg|png|webp)$/;
const OFFLINE_URL = "/offline";
/** The time (phone clock, ms) a snapshot arrived; its age, and the QR token's 5 minutes, count from it. */
const RECEIVED = "x-moz-received-at";
/** The shell is re-fetched at most this often when a page asks (every card mount posts "refresh-shell"). */
const SHELL_REFRESH_MS = 10 * 60_000;
const KEEP = new Set([SHELL_CACHE, ...PERSONAL_CACHES]);
const MANIFEST_FILES = ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];
const PUSH_ICON = "/icons/icon-192.png";
/** Android's status bar keeps only a picture's transparency: a white shape on nothing (scripts/twa-graphics.ts). */
const PUSH_BADGE = "/icons/badge-96.png";
const PUSH_FALLBACK_PATH = "/notifications";
const PUSH_GENERIC = { title: "Moz Rewards", body: "You have a new notification." };

/** Bumped when the account ends here: a response whose fetch began before it is never stored. */
let generation = 0;
/**
 * The signed-in account's tag, as its pages report it or, after a sign-out, as its first stored snapshot names it. null:
 * the last this worker heard is that nobody is signed in. undefined: it has heard nothing yet (it has just started).
 */
let owner = /** @type {string | null | undefined} */ (undefined);
/** The account the kept photos are known to go with (`claimPhotos`); undefined until checked in this worker's life. */
let photosOf = /** @type {string | undefined} */ (undefined);
let shellFetchedAt = 0;
/**
 * Set when a navigation fails for lack of network, cleared when one succeeds. Static files are intercepted only
 * while the network is down (this, or the browser says offline): online they never pass through the worker, so
 * a worker update can't cut a file's load (WebKit closes the old worker's in-flight fetches).
 */
let networkDown = false;

sw.addEventListener("install", (/** @type {ExtendableEvent} */ event) => {
  event.waitUntil(
    buildShell(NEXT_SHELL_CACHE).catch(async (err) => {
      await caches.delete(NEXT_SHELL_CACHE).catch(() => false);
      // A broken new version never replaces a working one. With none yet, push and the snapshots still work: the
      // shell comes with the next "refresh-shell". A full phone is never an error.
      if (sw.registration.active && !isQuota(err)) throw err;
    }),
  );
  if (URGENT_RELEASE) void sw.skipWaiting();
});

sw.addEventListener("activate", (/** @type {ExtendableEvent} */ event) => {
  event.waitUntil(
    (async () => {
      await promoteShell().catch(() => undefined);
      for (const name of await caches.keys()) if (!KEEP.has(name)) await caches.delete(name);
      for (const url of SNAPSHOTS.keys()) await keptSnapshot(url).catch(() => null);
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener("message", (/** @type {ExtendableMessageEvent} */ event) => {
  const data = event.data;
  const type = data && data.type;
  /** `ok: false`: a delete failed. A page from before P5-14 takes any answer as done, as it always did. */
  const answer = (/** @type {Promise<void>} */ work) => {
    const reply = (/** @type {boolean} */ ok) =>
      event.ports[0] && event.ports[0].postMessage({ ok });
    const answered = work.then(
      () => reply(true),
      () => reply(false),
    );
    event.waitUntil(answered.then(() => closing));
  };
  if (type === "signed-out") {
    // The answer waits for the caches only; a slow push service must not hold up the sign-out.
    answer(forgetPerson());
    event.waitUntil(endPushSubscription());
  } else if (type === "owner") {
    answer(setOwner(data.owner));
  } else if (type === "apply-update") {
    void sw.skipWaiting();
  } else if (type === "find-update") {
    // A tab that may have missed the new version's arrival (WebKit, KI-502): the new version introduces itself to it.
    const { waiting, installing } = sw.registration;
    const next = waiting || installing;
    const tab = /** @type {Client | null} */ (event.source);
    if (next && tab) next.postMessage({ type: "introduce", to: tab.id, waiting: waiting !== null });
  } else if (type === "introduce") {
    event.waitUntil(
      sw.clients
        .get(data.to)
        .then((tab) => tab && tab.postMessage({ type: "new-version", waiting: data.waiting })),
    );
  } else if (type === "refresh-shell") {
    if (Date.now() - shellFetchedAt > SHELL_REFRESH_MS) {
      event.waitUntil(buildShell(SHELL_CACHE).catch(() => undefined));
    }
  }
});

sw.addEventListener("push", (/** @type {PushEvent} */ event) => {
  const msg = readPush(event.data);
  event.waitUntil(
    sw.registration.showNotification(msg ? msg.title : PUSH_GENERIC.title, {
      body: msg ? msg.body : PUSH_GENERIC.body,
      icon: PUSH_ICON,
      badge: PUSH_BADGE,
      tag: msg ? msg.id : "moz-generic",
      data: { path: msg ? msg.path : PUSH_FALLBACK_PATH },
    }),
  );
});

sw.addEventListener("notificationclick", (/** @type {NotificationEvent} */ event) => {
  event.notification.close();
  const data = event.notification.data;
  const target = clickTarget(data && data.path, sw.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) if (w.url === target) return w.focus();
      return sw.clients.openWindow(target);
    })(),
  );
});

sw.addEventListener("fetch", (/** @type {FetchEvent} */ event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== sw.location.origin) return;
  if (SNAPSHOTS.has(url.pathname)) {
    event.respondWith(snapshotResponse(req, url.pathname));
  } else if (req.mode === "navigate") {
    event.respondWith(navigate(req));
  } else if (isPublicPhoto(url)) {
    event.respondWith(photo(event));
  } else if (url.pathname.startsWith("/_next/static/") || MANIFEST_FILES.includes(url.pathname)) {
    if (networkDown || !sw.navigator.onLine) event.respondWith(staticAsset(req));
  }
});

/**
 * Fetches the offline shell into `name`: every file it needs first, the page itself last, then files it no longer
 * names are dropped. Throws when any of them fails, so a page without its files is never served. `/offline` is fetched
 * without cookies (its HTML must stay signed out); the public files go as any page's would.
 */
async function buildShell(/** @type {string} */ name) {
  shellFetchedAt = Date.now();
  const page = await fetch(OFFLINE_URL, { credentials: "omit", cache: "no-store" });
  if (!page.ok || page.redirected) throw new Error("offline page unavailable");
  const html = await page.clone().text();
  const assets = new Set(MANIFEST_FILES);
  for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)) {
    assets.add(m[1].replace(/&amp;/g, "&"));
  }
  const cache = await caches.open(name);
  const store = async (/** @type {string} */ path) => {
    const hit = await cache.match(path);
    if (hit) return hit;
    const file = await fetch(path, { credentials: "same-origin" });
    if (!file.ok || file.redirected) throw new Error("shell file unavailable");
    await cache.put(path, file.clone());
    return file;
  };
  // Fonts and images the shell's stylesheets name (next/font files are named only in the CSS).
  const named = new Set();
  await Promise.all(
    [...assets].map(async (path) => {
      const file = await store(path);
      if (!path.endsWith(".css")) return;
      const css = await file.clone().text();
      // Next writes them relative to the stylesheet (`url(../media/x.woff2)`): resolve against its URL.
      for (const m of css.matchAll(/url\(\s*["']?([^)"']+)["']?\s*\)/g)) {
        const abs = new URL(m[1], new URL(path, sw.location.origin));
        if (abs.origin === sw.location.origin && abs.pathname.startsWith("/_next/static/media/")) {
          named.add(abs.pathname);
        }
      }
    }),
  );
  await Promise.all([...named].map((path) => store(path)));
  for (const path of named) assets.add(path);
  await cache.put(OFFLINE_URL, page);
  await dropOthers(cache, assets);
}

async function dropOthers(/** @type {Cache} */ cache, /** @type {Set<string>} */ assets) {
  for (const key of await cache.keys()) {
    const url = new URL(key.url);
    const path = url.pathname + url.search;
    if (path !== OFFLINE_URL && !assets.has(path)) await cache.delete(key);
  }
}

/** The installed shell takes the old one's place. Nothing built (a failed first install): the old one stays. */
async function promoteShell() {
  if (!(await caches.has(NEXT_SHELL_CACHE))) return;
  const next = await caches.open(NEXT_SHELL_CACHE);
  const page = await next.match(OFFLINE_URL);
  if (!page) return;
  const shell = await caches.open(SHELL_CACHE);
  const assets = new Set();
  for (const key of await next.keys()) {
    const url = new URL(key.url);
    const path = url.pathname + url.search;
    if (path === OFFLINE_URL) continue;
    const file = await next.match(key);
    if (file) await shell.put(path, file);
    assets.add(path);
  }
  await shell.put(OFFLINE_URL, page);
  await dropOthers(shell, assets);
}

const isQuota = (/** @type {unknown} */ err) =>
  Boolean(err) && /** @type {{ name?: unknown }} */ (err).name === "QuotaExceededError";

/** Network first; only a network failure falls back to the offline shell. */
async function navigate(/** @type {Request} */ req) {
  try {
    const res = await fetch(req);
    networkDown = false;
    return res;
  } catch (err) {
    networkDown = true;
    const shell = await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE });
    if (shell) return shell;
    throw err;
  }
}

/**
 * While the network is down. A built file (`/_next/static/`, its address changes with its content) comes straight from
 * the shell, never after a request that is bound to fail; the manifest and icons ask the network first.
 */
async function staticAsset(/** @type {Request} */ req) {
  const url = new URL(req.url);
  const kept = () => caches.match(url.pathname + url.search, { cacheName: SHELL_CACHE });
  const built = url.pathname.startsWith("/_next/static/");
  const first = built ? await kept() : undefined;
  if (first) return first;
  try {
    return await fetch(req);
  } catch (err) {
    const hit = built ? undefined : await kept();
    if (hit) return hit;
    throw err;
  }
}

/** A snapshot: network first, one kept copy for when there is no network. */
async function snapshotResponse(/** @type {Request} */ req, /** @type {string} */ url) {
  const startedIn = generation;
  /** @type {Response} */
  let res;
  try {
    res = await fetch(req);
  } catch {
    return (await servable(url)) || offline();
  }
  if (res.status === 200) {
    // Storage refused or full: the page still gets its answer.
    await keepSnapshot(url, res.clone(), startedIn).catch(() => undefined);
    return res;
  }
  if (res.status === 401) {
    // A refused delete must not cost the page its answer.
    await forgetPerson().catch(() => undefined);
  } else if (res.status === 403 || res.status === 404) {
    await dropCache(cacheOf(url)).catch(() => undefined);
  } else if (url === CARD_URL && (res.status === 429 || res.status >= 500)) {
    // Rate limited or a server error: the kept card only while its QR token is still good. The Wallet has none.
    const hit = await servable(url);
    if (hit && (await tokenFresh(hit))) return hit;
  }
  return res;
}

/**
 * The kept snapshot, when it may be shown: never one of somebody else than the person this worker last heard of (it is
 * only still here because the phone refused to delete it). A worker that has just started has heard of nobody, and
 * offline there is no page to tell it: then the kept copy is served, or a signed-in person would lose their card.
 */
async function servable(/** @type {string} */ url) {
  try {
    const hit = await keptSnapshot(url);
    if (!hit || owner === undefined) return hit;
    const of = (await hit.clone().json()).owner;
    return typeof of === "string" && of === owner ? hit : null;
  } catch {
    // Storage refused: as if nothing were kept.
    return null;
  }
}

const cacheOf = (/** @type {string} */ url) => /** @type {string} */ (SNAPSHOTS.get(url));

/** Stores it unless the account ended, or turned out to be another one, since the request began. */
async function keepSnapshot(
  /** @type {string} */ url,
  /** @type {Response} */ res,
  /** @type {number} */ startedIn,
) {
  const copy = await stamped(res);
  const of = (await copy.clone().json()).owner;
  const allowed = () =>
    startedIn === generation && typeof of === "string" && (owner == null || owner === of);
  if (!allowed()) return;
  // Asked for after the sign-out and answered with a card: this person is signed in now.
  if (owner === null) owner = of;
  // Before the put: this copy must not vouch for photos that were here first.
  await claimPhotos(of);
  const name = cacheOf(url);
  await (await caches.open(name)).put(url, copy);
  if (!allowed()) await dropCache(name);
}

/**
 * The account has ended on this phone (`next`: the one signed in instead, null for nobody): nothing of it stays, and
 * nothing still on its way is stored. Every cache is tried; rejects when the phone refused to empty one.
 */
async function forgetPerson(/** @type {string | null} */ next = null) {
  generation += 1;
  owner = next;
  photosOf = undefined;
  closing = closeNotifications();
  const gone = await Promise.allSettled(PERSONAL_CACHES.map((name) => dropCache(name)));
  if (gone.some((r) => r.status === "rejected")) throw new Error("a cache could not be deleted");
}

/**
 * Deletes a personal cache; when the phone refuses that, what is in it goes one by one, so a worker that starts later
 * (and has heard of nobody) finds nothing of the last person to serve. Rejects only when that is refused too.
 */
async function dropCache(/** @type {string} */ name) {
  try {
    await caches.delete(name);
  } catch {
    const cache = await caches.open(name);
    for (const key of await cache.keys()) await cache.delete(key);
  }
}

/** The last `closeNotifications`: a message event waits for it, the page's answer doesn't. */
let closing = Promise.resolve();

/**
 * The notifications still showing were for the person who has gone. A push that arrives later is shown as it is: a
 * push usually starts the worker afresh, so it can't know that the session has ended.
 */
async function closeNotifications() {
  try {
    for (const shown of await sw.registration.getNotifications()) shown.close();
  } catch {
    // A browser without the call, or one that refuses it: they stay, as before.
  }
}

/**
 * A page says whose it is (null: signed out). Another account's snapshots go; push is left alone. The new owner counts
 * from the start, also when a delete fails (this then rejects): what stays behind is not served to them.
 */
async function setOwner(/** @type {unknown} */ tag) {
  if (tag === null) return forgetPerson();
  if (typeof tag !== "string" || tag.length === 0 || tag.length > 22) return;
  if (typeof owner === "string" && owner !== tag) await forgetPerson(tag);
  else owner = tag;
  for (const url of SNAPSHOTS.keys()) {
    const hit = await keptSnapshot(url);
    // Unless another message came in between: that one does its own forgetting.
    if (hit && (await hit.json()).owner !== tag && owner === tag) await forgetPerson(tag);
  }
  await claimPhotos(tag);
}

/**
 * Photos name nobody, so the first time this worker hears of an account (its page or its snapshot) they stay only when
 * a snapshot already kept is that account's. A worker that has just started, with every snapshot past its day, can't
 * tell whose they are: they go (P5-13). `generation` is not bumped: this account's own card may be on its way.
 */
async function claimPhotos(/** @type {string} */ tag) {
  if (photosOf === tag) return;
  let samePerson = false;
  for (const url of SNAPSHOTS.keys()) {
    const hit = await keptSnapshot(url);
    if (hit && (await hit.json()).owner === tag) samePerson = true;
  }
  if (!samePerson) await dropCache(IMAGE_CACHE);
  photosOf = tag;
}

/** Our own public shop photos, plain or through the image optimiser; anything unusual in the address is not one. */
function isPublicPhoto(/** @type {URL} */ url) {
  if (url.pathname !== "/_next/image") return url.search === "" && PUBLIC_PHOTO.test(url.pathname);
  const of = url.searchParams.getAll("url");
  return of.length === 1 && PUBLIC_PHOTO.test(String(of[0]));
}

/** Stale-while-revalidate: the kept photo at once, a fresh copy behind it. */
async function photo(/** @type {FetchEvent} */ event) {
  const startedIn = generation;
  const hit = await caches.match(event.request, { cacheName: IMAGE_CACHE }).catch(() => undefined);
  const fresh = fetch(event.request).then((res) => {
    const copy = res.clone();
    event.waitUntil(keepPhoto(event.request, copy, startedIn).catch(() => undefined));
    return res;
  });
  if (!hit) return fresh;
  event.waitUntil(fresh.catch(() => undefined));
  return hit;
}

async function keepPhoto(
  /** @type {Request} */ req,
  /** @type {Response} */ res,
  /** @type {number} */ startedIn,
) {
  const type = res.headers.get("content-type") || "";
  if (res.status !== 200 || res.type !== "basic" || res.redirected || !type.startsWith("image/")) {
    return;
  }
  if (startedIn !== generation) return;
  const cache = await caches.open(IMAGE_CACHE);
  await cache.put(req, res);
  // `put` moves a refreshed photo to the end: the first ones are the longest unseen.
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(keys.length - IMAGE_LIMIT, 0))) await cache.delete(key);
  if (startedIn !== generation) await dropCache(IMAGE_CACHE);
}

/** The response with every original header (CSP, nosniff, no-store) plus the time it arrived. */
async function stamped(/** @type {Response} */ res) {
  const headers = new Headers(res.headers);
  headers.set(RECEIVED, String(Date.now()));
  return new Response(await res.arrayBuffer(), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * The kept snapshot, or null. Dropped (and deleted) once older than its `cacheUntil` (a day), or when the phone's
 * clock is behind the time it arrived.
 */
async function keptSnapshot(/** @type {string} */ url) {
  const name = cacheOf(url);
  const hit = await caches.match(url, { cacheName: name });
  if (!hit) return null;
  try {
    const body = await hit.clone().json();
    const age = ageOf(hit);
    if (age >= 0 && age < body.cacheUntil - body.serverNow) return hit;
  } catch {
    // Unreadable: dropped below.
  }
  await dropCache(name);
  return null;
}

/** Milliseconds since it arrived, on the phone's clock (NaN without the stamp). */
const ageOf = (/** @type {Response} */ res) =>
  Date.now() - Number(res.headers.get(RECEIVED) || Number.NaN);

async function tokenFresh(/** @type {Response} */ card) {
  const body = await card.clone().json();
  return ageOf(card) < body.expiresAt - body.serverNow;
}

function offline() {
  return new Response(JSON.stringify({ error: { code: "OFFLINE", message: "You're offline." } }), {
    status: 503,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/**
 * The push message `{ v, id, title, body, path }` (src/server/notifications/push-payload.ts), or null when it can't be
 * read: the caller then shows the generic notification (the browser punishes a push that shows none).
 */
function readPush(/** @type {PushMessageData | null} */ data) {
  try {
    const m = data ? data.json() : null;
    if (
      m &&
      typeof m.id === "string" &&
      typeof m.title === "string" &&
      typeof m.body === "string" &&
      m.title.length > 0
    ) {
      return {
        id: m.id.slice(0, 64),
        title: m.title.slice(0, 120),
        body: m.body.slice(0, 400),
        path: typeof m.path === "string" ? m.path : PUSH_FALLBACK_PATH,
      };
    }
  } catch {
    // Not JSON: the generic notification.
  }
  return null;
}

/**
 * Where a notification click goes: the path when it starts with one "/" (never "//" or "/\\") and resolves to this
 * origin, else the inbox. Pure (unit-tested with "//evil", "/\\evil", "https://evil", "javascript:").
 */
function clickTarget(/** @type {unknown} */ path, /** @type {string} */ origin) {
  const fallback = new URL(PUSH_FALLBACK_PATH, origin).href;
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\")
  ) {
    return fallback;
  }
  try {
    const url = new URL(path, origin);
    return url.origin === origin ? url.href : fallback;
  } catch {
    return fallback;
  }
}

/** Sign-out on this browser ends its push subscription too (the server already dropped it with the session). */
async function endPushSubscription() {
  try {
    const sub = await sw.registration.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch {
    // No push support or permission: nothing to end.
  }
}
