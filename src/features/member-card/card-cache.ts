import { reportUnlessChunkLoad } from "@/lib/chunk-load";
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

/**
 * What became of a message: "done" (also without a worker: nothing to tell), "failed" when the phone refused the worker
 * a delete (P5-14; a worker from before it never says so), "silent" when no answer came.
 */
type Told = "done" | "failed" | "silent";

/** Tells the worker, and waits (≤ 1 s) for its answer. */
async function tellWorker(
  message: { type: "signed-out" } | { type: "owner"; owner: string | null },
  waitMs = 1000,
): Promise<Told> {
  const worker = await activeWorker();
  if (!worker) return "done";
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = (told: Told): void => {
      clearTimeout(timer);
      resolve(told);
    };
    const timer = setTimeout(() => {
      done("silent");
    }, waitMs);
    channel.port1.onmessage = (event: MessageEvent<{ ok?: boolean } | null>) => {
      done(event.data?.ok === false ? "failed" : "done");
    };
    try {
      worker.postMessage(message, [channel.port2]);
    } catch {
      done("silent");
    }
  });
}

/** Closes what this app still shows on the phone: it was for the person who has gone (public/sw.js does the same). */
async function closeNotifications(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    for (const shown of (await reg?.getNotifications()) ?? []) shown.close();
  } catch {
    // No worker, or a browser without the call: nothing to close.
  }
}

/**
 * The page's own half of forgetting a person: card fetches in flight are aborted, their caches deleted, and the
 * notifications still showing closed (not waited for). The page does it too since an older worker may be in charge.
 */
async function dropPerson(): Promise<void> {
  for (const ctrl of inflight) ctrl.abort();
  inflight.clear();
  void closeNotifications();
  await dropPersonalCaches();
}

/**
 * The person is gone from this phone (a sign-out, an account deletion, a page loaded signed out): forgets them, has the worker drop any write from a fetch that began
 * earlier, and ends this browser's push subscription. Awaited before a sign-out navigates away (design check H1). When
 * the worker's delete failed the page tries once more, never longer: the next page load tries again, and until then the
 * worker serves nothing of it.
 */
export async function clearCardCache(): Promise<void> {
  await dropPerson();
  if ((await tellWorker({ type: "signed-out" })) === "failed") await dropPersonalCaches();
}

/**
 * The same forgetting when another account has signed in; its push is settled by `settlePush` (P5-13). "No owner" voids
 * every fetch still on its way in each worker since P5-02; an older one doesn't know the message and never answers, so
 * it gets the one it does know (not one that answered "failed": "signed-out" would end the new account's own push).
 */
async function forgetOther(): Promise<void> {
  await dropPerson();
  const told = await tellWorker({ type: "owner", owner: null });
  if (told === "silent") await tellWorker({ type: "signed-out" });
  else if (told === "failed") await dropPersonalCaches();
}

/** How long the server may take to say whose this browser's push subscription is. */
export const PUSH_ANSWER_MS = 10_000;

/**
 * Whether this browser's push is the signed-in account's now, or gone (`rebindPush`); false without an answer. A sign-in
 * doesn't end the session before it, so the server alone would go on sending the last person's pushes here.
 * `PushRebind` asks the same on every signed-in page (P5-14), but nobody waits for its answer: this page saw the change
 * of hands, so it ends push when no answer comes. It only ever touches the signed-in user's own subscription, so an
 * admin's view of a shop is fine too. Offline, nothing is fetched (KI-369).
 */
async function settlePush(): Promise<boolean> {
  if (!navigator.onLine) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, PUSH_ANSWER_MS);
  });
  const asked = import("@/features/notifications/push-client")
    .then(({ rebindPush }) => rebindPush())
    .catch((err: unknown) => {
      reportUnlessChunkLoad(err);
      return false;
    });
  return Promise.race([asked, late]).finally(() => {
    clearTimeout(timer);
  });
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
 * Someone else's push goes too (P5-13). Signed out, it ends here: the server's "live" session leaves out the shorter
 * limits of team accounts (12 h, 2 h for an admin). For another account the server says whose it is; with no answer, or
 * a page left before one, it ends here; the next load brings the account's own back if push was turned on or re-bound in
 * this session, otherwise the account turns it on again.
 */
export async function syncOwner(owner: string | null): Promise<void> {
  const kept = await Promise.all([keptCard(), keptWallet()]);
  if (!kept.some((k) => k !== null && k.owner !== owner)) {
    await tellWorker({ type: "owner", owner });
    return;
  }
  if (owner === null) return clearCardCache();
  const endPush = (): Promise<Told> => tellWorker({ type: "signed-out" });
  // Once the caches are gone no later page sees the change of hands, so this one must finish the job.
  const left = (): void => void endPush();
  window.addEventListener("pagehide", left, { once: true });
  try {
    await forgetOther();
    await tellWorker({ type: "owner", owner });
    if (await settlePush()) return;
    await endPush();
    await tellWorker({ type: "owner", owner });
  } finally {
    window.removeEventListener("pagehide", left);
  }
}

/**
 * The kept Wallet for the offline page, only when it is the same person's as the kept card; two people's leftovers
 * (it should never happen) are both dropped, and push ends: offline, nobody can say whose it is.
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
