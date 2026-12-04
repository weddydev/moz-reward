"use client";

import { useEffect } from "react";

/**
 * While something is still waiting and the phone says it is online, the sender tries again after these delays
 * (then every last one): the first send after `online` often fails because the line isn't really up yet, and
 * nothing else would retry until the next `online` event (human, 27 Nov 2026: stuck on "You're offline").
 */
export const QUEUE_RETRY_MS = [3_000, 10_000, 30_000] as const;

/**
 * Sends what the phone saved while offline: on load, on every `online` event, when the page is shown again, on
 * `flushEvent`, and again after `QUEUE_RETRY_MS` while anything waits. One run at a time. `send` and `waiting` must
 * be stable (`useCallback`).
 */
export function useQueueSender({
  send,
  waiting,
  queuedEvent,
  flushEvent,
}: {
  send: () => Promise<void>;
  waiting: () => boolean;
  /** Fired on window when something is queued. */
  queuedEvent: string;
  flushEvent?: string;
}): void {
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let running = false;
    let stopped = false;
    const schedule = (): void => {
      clearTimeout(retry);
      if (stopped) return;
      const delay = QUEUE_RETRY_MS[Math.min(attempt, QUEUE_RETRY_MS.length - 1)];
      attempt += 1;
      retry = setTimeout(() => {
        void flush();
      }, delay);
    };
    const flush = async (): Promise<void> => {
      // Offline: nothing is tried and nothing is scheduled; `online` (or the page shown again) starts it.
      if (running || !navigator.onLine) return;
      clearTimeout(retry);
      running = true;
      try {
        await send();
      } finally {
        running = false;
      }
      if (stopped) return;
      if (waiting()) schedule();
      else attempt = 0;
    };
    const now = (): void => {
      attempt = 0;
      void flush();
    };
    const onVisible = (): void => {
      if (!document.hidden) now();
    };
    // Queued while the phone says it is online (the send threw): try again after the first delay.
    const onQueued = (): void => {
      if (!running && navigator.onLine) schedule();
    };
    void flush();
    window.addEventListener("online", now);
    window.addEventListener("pageshow", now);
    if (flushEvent) window.addEventListener(flushEvent, now);
    window.addEventListener(queuedEvent, onQueued);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(retry);
      window.removeEventListener("online", now);
      window.removeEventListener("pageshow", now);
      if (flushEvent) window.removeEventListener(flushEvent, now);
      window.removeEventListener(queuedEvent, onQueued);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [send, waiting, queuedEvent, flushEvent]);
}
