"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { toast } from "@/components/ui/Toast";
import { useQueueSender } from "@/lib/use-queue-sender";
import { requestPointsAction } from "./actions";
import {
  afterSend,
  browserQueueStorage,
  dropQueued,
  keepOwnQueue,
  QUEUE_EVENT,
  readQueue,
} from "./request-queue";

// Its own module, apart from RequestPoints.tsx: the customer layout mounts only the sender on every customer page,
// so the shop page's button (and its icons) stays out of every page's initial JS (P3-14 step L3, /offers ceiling).

export const REQUEST_OPEN_TOAST = "You already have a request waiting at this shop.";
/** Asks `QueuedRequestSender` to try now (the queued card's "Send now"). */
export const QUEUE_FLUSH_EVENT = "moz:request-queue-flush";

/**
 * Sends the phone's queued requests (request-queue.ts) when it is online: on load, on every `online` event, when
 * the page is shown again (an `online` event missed while the phone was in Settings), on "Send now", and, while a
 * tap is still waiting, again after `QUEUE_RETRY_MS` (a first send that failed because the line wasn't really
 * back). One at a time, each with its own key. A request the server answers for good is dropped (sent → the page
 * refreshes into its pending state; refused → the reason as a toast); no answer, or a short-lived refusal, keeps
 * it for next time. Mounted once, in the customer layout.
 */
export function QueuedRequestSender({ userId }: { userId: string }): null {
  const router = useRouter();

  const send = useCallback(async (): Promise<void> => {
    const storage = browserQueueStorage();
    let changed = false;
    for (const entry of readQueue(storage, userId, new Date())) {
      let outcome: Parameters<typeof afterSend>[0];
      let message: string | null = null;
      let alreadyOpen = false;
      try {
        const res = await requestPointsAction({
          shopId: entry.shopId,
          idempotencyKey: entry.key,
          clientRequestedAt: entry.at,
        });
        outcome = res.ok ? { ok: true } : { ok: false, code: res.error.code };
        if (!res.ok) message = res.error.message;
        // Another request was already waiting there: say so, not "sent" (code review LOW 4, P1-C close).
        else alreadyOpen = res.data.outcome === "open";
      } catch {
        outcome = { thrown: true };
      }
      if (afterSend(outcome) === "keep") continue;
      dropQueued(storage, userId, entry.key, new Date());
      changed = true;
      if (message) toast(message, "error");
      else if (alreadyOpen) toast(REQUEST_OPEN_TOAST);
      else toast("Your saved request was sent.", "success");
    }
    if (changed) {
      window.dispatchEvent(new Event(QUEUE_EVENT));
      router.refresh();
    }
  }, [router, userId]);
  const waiting = useCallback(
    () => readQueue(browserQueueStorage(), userId, new Date()).length > 0,
    [userId],
  );

  // Another account's leftovers and stale taps go before anything is sent (security review re-check, P1-C close).
  useEffect(() => {
    keepOwnQueue(browserQueueStorage(), userId, new Date());
  }, [userId]);
  useQueueSender({ send, waiting, queuedEvent: QUEUE_EVENT, flushEvent: QUEUE_FLUSH_EVENT });

  return null;
}
