"use client";

import { useCallback, useEffect } from "react";
import { toast } from "@/components/ui/Toast";
import { afterSend, browserQueueStorage } from "@/features/shop/request-queue";
import { useQueueSender } from "@/lib/use-queue-sender";
import { sendFeedbackAction } from "./actions";
import {
  FEEDBACK_QUEUED_EVENT,
  FEEDBACK_SENT_EVENT,
  type FeedbackSentDetail,
  readFeedbackQueue,
  writeFeedbackQueue,
} from "./feedback-queue";

/** Sends feedback saved offline, each with its own key. Mounted once, in the customer layout. */
export function FeedbackSender({ userId }: { userId: string }): null {
  const send = useCallback(async (): Promise<void> => {
    const storage = browserQueueStorage();
    for (const { input } of readFeedbackQueue(storage, userId, new Date())) {
      let outcome: Parameters<typeof afterSend>[0];
      let message: string | null = null;
      try {
        const res = await sendFeedbackAction(input);
        outcome = res.ok ? { ok: true } : { ok: false, code: res.error.code };
        if (!res.ok) message = res.error.message;
      } catch {
        outcome = { thrown: true };
      }
      if (afterSend(outcome) === "keep") continue;
      writeFeedbackQueue(
        storage,
        readFeedbackQueue(storage, userId, new Date()).filter(
          (e) => e.input.idempotencyKey !== input.idempotencyKey,
        ),
      );
      window.dispatchEvent(
        new CustomEvent<FeedbackSentDetail>(FEEDBACK_SENT_EVENT, {
          detail: { idempotencyKey: input.idempotencyKey, error: message },
        }),
      );
      if (message) toast(message, "error");
      else toast("Your saved feedback was sent to the shop.", "success");
    }
  }, [userId]);
  const waiting = useCallback(
    () => readFeedbackQueue(browserQueueStorage(), userId, new Date()).length > 0,
    [userId],
  );
  // Another account's leftovers and stale entries go before anything is sent.
  useEffect(() => {
    const storage = browserQueueStorage();
    writeFeedbackQueue(storage, readFeedbackQueue(storage, userId, new Date()));
  }, [userId]);
  useQueueSender({ send, waiting, queuedEvent: FEEDBACK_QUEUED_EVENT });
  return null;
}
