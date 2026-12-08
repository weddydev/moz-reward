import type { QueueStorage } from "@/features/shop/request-queue";
import type { FeedbackInput } from "./input";

export type { FeedbackInput };

/**
 * Private feedback written with no signal (P3-01): kept on this phone with its idempotency key and sent once it is
 * back online. It belongs to the account that wrote it; another account signing in discards it, and a sign-out that
 * worked clears it (`clearFeedbackQueue`, through `clearQueue` in `SignOutButton` and `EnrolTotp`).
 */
export type QueuedFeedback = { userId: string; at: string; input: FeedbackInput };

export const FEEDBACK_QUEUE_KEY = "moz:feedback-queue:v1";
export const FEEDBACK_QUEUED_EVENT = "moz:feedback-queued";
/** Fired by FeedbackSender once a saved entry is done with: sent (`error` null) or refused for good. An open
 * ReviewSheet with that key replaces its "saved, will be sent" line (P3-A close QA). */
export const FEEDBACK_SENT_EVENT = "moz:feedback-sent";
export type FeedbackSentDetail = { idempotencyKey: string; error: string | null };
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX = 10;

const isEntry = (v: unknown): v is QueuedFeedback => {
  const e = v as Partial<QueuedFeedback> | null;
  return (
    typeof e?.userId === "string" &&
    typeof e.at === "string" &&
    typeof e.input?.idempotencyKey === "string"
  );
};

const fresh = (e: QueuedFeedback, now: Date): boolean =>
  now.getTime() - Date.parse(e.at) < MAX_AGE_MS;

export function readFeedbackQueue(
  storage: QueueStorage | null,
  userId: string,
  now: Date,
): QueuedFeedback[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(FEEDBACK_QUEUE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).filter((e) => e.userId === userId && fresh(e, now));
  } catch {
    return [];
  }
}

/**
 * Replaces the queue with these entries, less any older than 7 days (P3-14 security review: every write prunes, so a
 * note saved on a shared phone when the session ended doesn't outlive its week); false when the phone can't store
 * them.
 */
export function writeFeedbackQueue(
  storage: QueueStorage | null,
  entries: readonly QueuedFeedback[],
  now: Date = new Date(),
): boolean {
  if (!storage) return false;
  const kept = entries.filter((e) => fresh(e, now)).slice(-MAX);
  try {
    if (kept.length === 0) storage.removeItem(FEEDBACK_QUEUE_KEY);
    else storage.setItem(FEEDBACK_QUEUE_KEY, JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

/** Empties this phone's saved feedback (sign-out). */
export function clearFeedbackQueue(storage: QueueStorage | null): void {
  writeFeedbackQueue(storage, []);
}
