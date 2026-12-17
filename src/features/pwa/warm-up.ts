import {
  CARD_URL,
  cardOnPage,
  keptCard,
  keptWallet,
  registerCardWorker,
  WALLET_URL,
} from "@/features/member-card/card-cache";
import { REFRESH_AFTER_MS } from "@/features/member-card/qr-state";
import { updateStarting } from "@/lib/update-hold";
import { needsWarm, WALLET_WARM_MS } from "./warm-rules";

/** The worker in charge of this page, waiting for a first install to take over (at most 10 s). */
function controlled(sw: ServiceWorkerContainer): Promise<boolean> {
  if (sw.controller) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      sw.removeEventListener("controllerchange", done);
      resolve(sw.controller !== null);
    };
    const timer = setTimeout(done, 10_000);
    sw.addEventListener("controllerchange", done);
  });
}

/**
 * Makes one signed-in visit to any customer page enough to go offline (P5-02, PRODUCT §18): the worker, the Wallet
 * snapshot and, unless a card on the page fetches it itself, the member card. The answers are only read by the worker.
 * Not while a tapped update is starting (KI-370): the page reloads under it and warms up then.
 * Production builds only, like the worker. Never throws: with no network or storage everything works as before.
 */
export async function warmOffline(pathname: string): Promise<void> {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
  if (updateStarting()) return;
  try {
    await registerCardWorker();
    if (!(await controlled(navigator.serviceWorker)) || !navigator.onLine) return;
    const now = Date.now();
    const wallet = await keptWallet();
    const jobs: string[] = [];
    if (pathname === "/wallet" || needsWarm(wallet?.receivedAt ?? null, now, WALLET_WARM_MS))
      jobs.push(WALLET_URL);
    if (!cardOnPage()) {
      const card = await keptCard();
      if (needsWarm(card?.receivedAt ?? null, now, REFRESH_AFTER_MS)) jobs.push(CARD_URL);
    }
    for (const url of jobs) {
      if (updateStarting()) return;
      const res = await fetch(url, { cache: "no-store", credentials: "same-origin" });
      await res.body?.cancel();
    }
  } catch {
    // Every cache is optional (PRODUCT §18): the next page tries again.
  }
}
