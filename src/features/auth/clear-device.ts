import { clearCardCache } from "@/features/member-card/card-cache";
import { FEEDBACK_QUEUE_KEY } from "@/features/reviews/feedback-queue";
import { REVIEW_DRAFT_KEY } from "@/features/reviews/review-draft";
import { browserQueueStorage, clearQueue, QUEUE_KEY } from "@/features/shop/request-queue";
import { bestKey } from "@/lib/game/best";
import { pendingKey } from "@/lib/game/pending";
import { pourSeenKey } from "@/lib/motion/ingot";
import { forgetAccountPreferences } from "@/lib/preferences-forget";
import { offersAskKey } from "@/lib/push-support";

/** Keys that name an account, a shop or a visit after one of these prefixes: every one on this device goes. */
const LOCAL_PREFIXES = [bestKey(""), pendingKey(""), offersAskKey("")];
const SESSION_PREFIXES = [pourSeenKey("")];

function removeByPrefix(storage: () => Storage, prefixes: readonly string[]): void {
  try {
    const store = storage();
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key !== null && prefixes.some((p) => key.startsWith(p))) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // Storage blocked (private mode, a sandboxed frame): nothing was stored there either.
  }
}

/** Whether a sign-out would delete something not sent yet: a point request, feedback, a review or a game score. */
export function unsentOnDevice(): boolean {
  try {
    const store = window.localStorage;
    if ([QUEUE_KEY, FEEDBACK_QUEUE_KEY, REVIEW_DRAFT_KEY].some((k) => store.getItem(k) !== null))
      return true;
    for (let i = 0; i < store.length; i++)
      if (store.key(i)?.startsWith(pendingKey(""))) return true;
  } catch {
    // Storage blocked: nothing waits there.
  }
  return false;
}

/**
 * What a signed-in account leaves on this device, removed once its session has really ended (sign-out, P1-14 / P3-A
 * close; account deletion, P5-01): the offline-queued point requests, private feedback and half-written review, the
 * cached member card, Wallet and photos (awaited, so they are gone before the page unloads), the Stack the Gold best
 * and unsent scores (FOLLOWUPS L303: every account's on this device, since the key names an account the next person
 * shouldn't learn), each shop page's "Not now" to its offers (the key names a shop they belong to) and this tab's "ingot already poured" marks (they name the person's shops and visits). Sounds
 * and "Reduce animations" go when they followed this account's profile, and stay when they are the device's own
 * (`preferences-forget.ts`).
 *
 * `clear-device.test.ts` holds every storage key and cache the app writes, kept or cleared: a new one is added there.
 */
export async function clearAccountDataOnDevice(): Promise<void> {
  clearQueue(browserQueueStorage());
  removeByPrefix(() => window.localStorage, LOCAL_PREFIXES);
  removeByPrefix(() => window.sessionStorage, SESSION_PREFIXES);
  forgetAccountPreferences();
  await clearCardCache();
}
