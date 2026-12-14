import { clearCardCache } from "@/features/member-card/card-cache";
import { browserQueueStorage, clearQueue } from "@/features/shop/request-queue";
import { bestKey } from "@/lib/game/best";

/** Every Stack the Gold best-score key starts with this (`bestKey(<account id>)`). */
const BEST_PREFIX = bestKey("");

/**
 * What a signed-in account leaves on this device, removed once its session has really ended (sign-out, P1-14 / P3-A
 * close; account deletion, P5-01): the offline-queued point requests and private feedback, the cached member card
 * (awaited, so it is gone before the page unloads) and the Stack the Gold best scores (FOLLOWUPS L303: every account's
 * on this device, since the key names an account the next person shouldn't learn). Device preferences (sounds,
 * animations) stay: they belong to the device, not the account.
 */
export async function clearAccountDataOnDevice(): Promise<void> {
  clearQueue(browserQueueStorage());
  try {
    const store = window.localStorage;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(BEST_PREFIX)) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // Storage blocked (private mode, a sandboxed frame): nothing was stored there either.
  }
  await clearCardCache();
}
