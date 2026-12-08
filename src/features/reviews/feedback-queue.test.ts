import { expect, it } from "vitest";
import {
  FEEDBACK_QUEUE_KEY,
  type QueuedFeedback,
  readFeedbackQueue,
  writeFeedbackQueue,
} from "./feedback-queue";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-08T12:00:00Z");
const entry = (userId: string, ageMs: number): QueuedFeedback => ({
  userId,
  at: new Date(now.getTime() - ageMs).toISOString(),
  input: {
    shopId: "s1",
    stars: 1,
    chips: [],
    note: "Cold",
    receiptId: null,
    idempotencyKey: `k-${String(ageMs)}`,
  },
});

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

it("[P3-14] every write drops notes older than 7 days, so a shared phone doesn't keep them", () => {
  const storage = memoryStorage();
  expect(writeFeedbackQueue(storage, [entry("u1", 8 * DAY), entry("u1", DAY)], now)).toBe(true);
  const kept = JSON.parse(storage.items.get(FEEDBACK_QUEUE_KEY) ?? "[]") as QueuedFeedback[];
  expect(kept.map((e) => e.input.idempotencyKey)).toEqual([`k-${String(DAY)}`]);
  expect(readFeedbackQueue(storage, "u1", now)).toHaveLength(1);
  // Only expired notes left: the key itself goes.
  expect(writeFeedbackQueue(storage, [entry("u1", 7 * DAY)], now)).toBe(true);
  expect(storage.items.has(FEEDBACK_QUEUE_KEY)).toBe(false);
});
