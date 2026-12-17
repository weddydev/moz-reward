import { updateStarting } from "@/lib/update-hold";
import type { WalletSnapshot } from "@/lib/wallet-snapshot";
import { type CardToken, cardKept } from "./qr-state";

/**
 * The page's side of the offline member card and Wallet (P1-14, P5-02; public/sw.js is the worker's side). Every call is guarded:
 * no Cache API (old browser, insecure origin), a private window that refuses storage, or no worker all mean
 * "nothing cached", never an error (PRODUCT §18: every cache is optional).
 */
export const CARD_CACHE = "moz-card-token";
export const CARD_URL = "/api/me/member-qr";
export const WALLET_CACHE = "moz-wallet-snapshot";
export const WALLET_URL = "/api/me/wallet-snapshot";
/**
 * Every cache that belongs to a person (public/sw.js PERSONAL_CACHES). The page deletes them itself too: the worker in
 * charge may be an older version that doesn't know them all.
 */
export const PERSONAL_CACHES = [CARD_CACHE, WALLET_CACHE, "moz-images-v1"] as const;
export const RECEIVED_HEADER = "x-moz-received-at";
export { OFFLINE_SHELL_ATTR } from "./offline-shell";

/** The full payload as the route sends it (qr-state's CardToken plus the cache fields). */
export type CardPayload = CardToken & { cacheUntil: number; owner: string };

export type CardFetch =
  | { kind: "card"; payload: CardPayload; receivedAt: number }
  /** Signed in without a customer profile (staff-only account): no card. */
  | { kind: "none" }
  | { kind: "signed-out" }
  /** No network and nothing cached, or a server/limit error: keep what is shown. */
  | { kind: "unavailable" };

const inflight = new Set<AbortController>();

/** Fetches the card payload; aborted by `clearCardCache` (a sign-out must never race a refetch, H1). */
export async function fetchCard(now: () => number = Date.now): Promise<CardFetch> {
  const ctrl = new AbortController();
  inflight.add(ctrl);
  try {
    const res = await fetch(CARD_URL, {
      cache: "no-store",
      credentials: "same-origin",
      signal: ctrl.signal,
    });
    if (res.status === 200) {
      const payload = (await res.json()) as CardPayload;
      // From the worker's cache: count from when it first arrived, never from now (a stale token must not
      // get five fresh minutes).
      const stamped = Number(res.headers.get(RECEIVED_HEADER));
      const receivedAt = stamped > 0 ? stamped : now();
      // A cached copy past its day (or from a clock that went back) is dropped here too, not only by the worker.
      if (stamped > 0 && !cardKept(payload, receivedAt, now())) {
        await dropCachedCard();
        return { kind: "unavailable" };
      }
      return { kind: "card", payload, receivedAt };
    }
    if (res.status === 404) return { kind: "none" };
    if (res.status === 401) return { kind: "signed-out" };
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  } finally {
    inflight.delete(ctrl);
  }
}

function cachesApi(): CacheStorage | null {
  try {
    return typeof caches === "undefined" ? null : caches;
  } catch {
    return null;
  }
}

async function dropCachedCard(): Promise<void> {
  try {
    await cachesApi()?.delete(CARD_CACHE);
  } catch {
    // Storage refused: nothing was cached.
  }
}

async function dropPersonalCaches(): Promise<void> {
  try {
    const api = cachesApi();
    if (api) await Promise.all(PERSONAL_CACHES.map((name) => api.delete(name)));
  } catch {
    // Storage refused: nothing was cached.
  }
}

/** The worker in charge, or the installed one when this page loaded past it (a hard reload). */
async function activeWorker(): Promise<ServiceWorker | null> {
  // No `serviceWorker` on an insecure origin, whatever the types say.
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
  try {
    return (await navigator.serviceWorker.getRegistration("/"))?.active ?? null;
  } catch {
    return null;
  }
}

/** Tells the worker, and waits (≤ 1 s) for its answer. */
async function tellWorker(
  message: { type: "signed-out" } | { type: "owner"; owner: string | null },
  waitMs = 1000,
): Promise<void> {
  const worker = await activeWorker();
  if (!worker) return;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, waitMs);
    channel.port1.onmessage = done;
    try {
      worker.postMessage(message, [channel.port2]);
    } catch {
      done();
    }
  });
}

/**
 * Forgets the person: aborts card fetches in flight, deletes their caches and has the worker drop any write
 * from a fetch that began earlier. Awaited before a sign-out navigates away (design check H1).
 */
export async function clearCardCache(): Promise<void> {
  for (const ctrl of inflight) ctrl.abort();
  inflight.clear();
  await dropPersonalCaches();
  await tellWorker({ type: "signed-out" });
}

type Kept = { owner: string; receivedAt: number } | null;

/** What the phone keeps under `url`: whose it is ("" when unreadable) and when it arrived; null when nothing. */
async function keptOf(cacheName: string, url: string): Promise<Kept> {
  try {
    const api = cachesApi();
    if (!api || !(await api.has(cacheName))) return null;
    const hit = await (await api.open(cacheName)).match(url);
    if (!hit) return null;
    const receivedAt = Number(hit.headers.get(RECEIVED_HEADER));
    const body = (await hit.json().catch(() => ({}))) as { owner?: unknown };
    return { owner: typeof body.owner === "string" ? body.owner : "", receivedAt };
  } catch {
    return null;
  }
}

export const keptCard = (): Promise<Kept> => keptOf(CARD_CACHE, CARD_URL);
export const keptWallet = (): Promise<Kept> => keptOf(WALLET_CACHE, WALLET_URL);

/**
 * A page loaded for `owner` (null: signed out). Anything kept for someone else goes, and the worker is always told,
 * also when nothing is kept: another account's answer may still be on its way (P5-02 design check H2).
 */
export async function syncOwner(owner: string | null): Promise<void> {
  const kept = await Promise.all([keptCard(), keptWallet()]);
  if (kept.some((k) => k !== null && k.owner !== owner)) await clearCardCache();
  await tellWorker({ type: "owner", owner });
}

/**
 * The kept Wallet for the offline page, only when it is the same person's as the kept card; two people's leftovers
 * (it should never happen) are both dropped.
 */
export async function offlineWallet(): Promise<{
  wallet: WalletSnapshot;
  receivedAt: number;
} | null> {
  const card = await keptCard();
  if (!card) return null;
  try {
    const res = await fetch(WALLET_URL, { cache: "no-store", credentials: "same-origin" });
    if (res.status !== 200) return null;
    const wallet = (await res.json()) as WalletSnapshot;
    if (wallet.owner !== card.owner) {
      await clearCardCache();
      return null;
    }
    const stamped = Number(res.headers.get(RECEIVED_HEADER));
    return { wallet, receivedAt: stamped > 0 ? stamped : Date.now() };
  } catch {
    return null;
  }
}

/** Member cards on this page: they fetch the card themselves, so the warm-up leaves it to them. */
let liveCards = 0;
export const cardOnPage = (): boolean => liveCards > 0;
export function holdLiveCard(): () => void {
  liveCards += 1;
  return () => {
    liveCards -= 1;
  };
}

/**
 * Registers the worker (production builds only: in `next dev` it would keep dev files) and asks it to refresh
 * the offline shell. Never throws; never reloads the page.
 */
export async function registerCardWorker(): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
    // A tapped update is starting, with a shell of its own: the old worker is left to finish (KI-370).
    if (updateStarting()) return;
    (reg.active ?? navigator.serviceWorker.controller)?.postMessage({ type: "refresh-shell" });
  } catch {
    // Blocked (private mode, a test that blocks workers): the card still works online.
  }
}
