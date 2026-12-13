import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { clearQueue, keepOwnQueue } from "@/features/shop/request-queue";
import {
  clearReviewDraft,
  keepOwnReviewDraft,
  readReviewDraft,
  REVIEW_DRAFT_KEY,
  type ReviewDraft,
  writeReviewDraft,
} from "./review-draft";

const HOUR = 60 * 60 * 1000;
/** The sheet's idempotency key (a UUID, as `newId` makes). */
const DRAFT_KEY = randomUUID();
const now = new Date("2026-12-09T12:00:00Z");

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

const draft = (over: Partial<ReviewDraft> = {}): ReviewDraft => ({
  userId: "u1",
  shopId: "s1",
  receiptId: null,
  at: now.toISOString(),
  key: DRAFT_KEY,
  stars: 4,
  chips: ["friendly"],
  note: "Lovely flat white",
  ownWords: null,
  ...over,
});

it("[P3-14] a half-written review comes back for the same account, shop and receipt (FOLLOWUPS #184)", () => {
  const storage = memoryStorage();
  expect(writeReviewDraft(storage, draft())).toBe(true);
  expect(readReviewDraft(storage, { userId: "u1", shopId: "s1", receiptId: null }, now)).toEqual(
    draft(),
  );
  // Another shop or another receipt: not this sheet's draft (kept for its own sheet until overwritten).
  expect(readReviewDraft(storage, { userId: "u1", shopId: "s2", receiptId: null }, now)).toBeNull();
  expect(readReviewDraft(storage, { userId: "u1", shopId: "s1", receiptId: "r1" }, now)).toBeNull();
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(true);
});

it("[P3-14] another account never sees the draft, and reading it as them removes it (shared phone)", () => {
  const storage = memoryStorage();
  writeReviewDraft(storage, draft());
  expect(readReviewDraft(storage, { userId: "u2", shopId: "s1", receiptId: null }, now)).toBeNull();
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
});

it("[P3-14] a draft older than a day is dropped, and a damaged one is ignored", () => {
  const storage = memoryStorage();
  writeReviewDraft(storage, draft({ at: new Date(now.getTime() - 25 * HOUR).toISOString() }));
  expect(readReviewDraft(storage, { userId: "u1", shopId: "s1", receiptId: null }, now)).toBeNull();
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  for (const raw of ["{", "[]", '{"userId":"u1"}', "null"]) {
    storage.items.set(REVIEW_DRAFT_KEY, raw);
    expect(
      readReviewDraft(storage, { userId: "u1", shopId: "s1", receiptId: null }, now),
    ).toBeNull();
  }
});

it("[P3-14] an empty review stores nothing, and a full storage or none at all fails quietly", () => {
  const storage = memoryStorage();
  writeReviewDraft(storage, draft());
  expect(writeReviewDraft(storage, draft({ stars: 0, chips: [], note: "  " }))).toBe(true);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  expect(writeReviewDraft(null, draft())).toBe(false);
  const full = {
    ...memoryStorage(),
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  expect(writeReviewDraft(full, draft())).toBe(false);
  expect(() => {
    clearReviewDraft(null);
  }).not.toThrow();
});

it("[P3-14] a sign-out that worked clears the draft with the other saved queues", () => {
  const storage = memoryStorage();
  writeReviewDraft(storage, draft());
  clearQueue(storage);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
});

it("[P3-14] a stored draft out of bounds is dropped: key not a UUID, too many or too long chips, own words too long", () => {
  const storage = memoryStorage();
  const sheet = { userId: "u1", shopId: "s1", receiptId: null };
  for (const bad of [
    draft({ key: "k1" }),
    draft({ chips: Array.from({ length: 21 }, (_, i) => `c${String(i)}`) }),
    draft({ chips: ["x".repeat(65)] }),
    draft({ ownWords: "x".repeat(501) }),
    draft({ note: "x".repeat(501) }),
  ]) {
    storage.items.set(REVIEW_DRAFT_KEY, JSON.stringify(bad));
    expect(readReviewDraft(storage, sheet, now)).toBeNull();
  }
});

it("[P3-14] every signed-in load keeps only this account's fresh draft (security review LOW-2)", () => {
  const storage = memoryStorage();
  writeReviewDraft(storage, draft());
  keepOwnReviewDraft(storage, "u1", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(true);
  keepOwnReviewDraft(storage, "u2", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  writeReviewDraft(storage, draft({ at: new Date(now.getTime() - 25 * HOUR).toISOString() }));
  keepOwnReviewDraft(storage, "u1", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  storage.items.set(REVIEW_DRAFT_KEY, "{");
  keepOwnQueue(storage, "u1", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  expect(() => {
    keepOwnReviewDraft(null, "u1", now);
  }).not.toThrow();
});

it("[P4-10] a draft dated in the future is not the sheet's own: read and the signed-in load both drop it (age >= 0)", () => {
  const storage = memoryStorage();
  const sheet = { userId: "u1", shopId: "s1", receiptId: null };
  writeReviewDraft(storage, draft({ at: new Date(now.getTime() + 1000).toISOString() }));
  expect(readReviewDraft(storage, sheet, now)).toBeNull();
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  writeReviewDraft(storage, draft({ at: new Date(now.getTime() + 1000).toISOString() }));
  keepOwnReviewDraft(storage, "u1", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(false);
  // Written this very instant (age 0): still the sheet's own.
  writeReviewDraft(storage, draft());
  expect(readReviewDraft(storage, sheet, now)).toEqual(draft());
  keepOwnReviewDraft(storage, "u1", now);
  expect(storage.items.has(REVIEW_DRAFT_KEY)).toBe(true);
});
