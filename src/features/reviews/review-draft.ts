import type { QueueStorage } from "@/features/shop/request-queue";
import { NOTE_MAX } from "@/lib/feedback";

/**
 * The open review sheet's half-written review (P3-14, FOLLOWUPS #184): a refresh with `?rate=1` reopens the sheet
 * with the stars, chips and note the customer had, and the same idempotency key, so a send that was in flight when the
 * page went can't arrive twice. One draft per phone, for the account that wrote it: another account reading it
 * removes it, a day takes it, closing or sending the sheet clears it, and so does a sign-out that worked (`clearQueue`).
 */
export type ReviewDraft = {
  userId: string;
  shopId: string;
  receiptId: string | null;
  at: string;
  /** The sheet's idempotency key. */
  key: string;
  stars: number;
  chips: string[];
  note: string;
  /** The customer's own words while a suggested draft has their place (ReviewHelp). */
  ownWords: string | null;
};

export const REVIEW_DRAFT_KEY = "moz:review-draft:v1";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** 0 (not rated yet) to 5, every value alike (COMPLIANCE §1: nothing here depends on which rating it is). */
const isScore = (n: unknown): boolean =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 5;

const isDraft = (v: unknown): v is ReviewDraft => {
  const d = v as Partial<ReviewDraft> | null;
  return (
    typeof d === "object" &&
    d !== null &&
    typeof d.userId === "string" &&
    typeof d.shopId === "string" &&
    (d.receiptId === null || typeof d.receiptId === "string") &&
    typeof d.at === "string" &&
    typeof d.key === "string" &&
    isScore(d.stars) &&
    Array.isArray(d.chips) &&
    d.chips.every((c) => typeof c === "string") &&
    typeof d.note === "string" &&
    d.note.length <= NOTE_MAX &&
    (d.ownWords === null || typeof d.ownWords === "string")
  );
};

export function clearReviewDraft(storage: QueueStorage | null): void {
  try {
    storage?.removeItem(REVIEW_DRAFT_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** This sheet's draft, if the phone holds one for this account, shop and receipt. */
export function readReviewDraft(
  storage: QueueStorage | null,
  sheet: { userId: string; shopId: string; receiptId: string | null },
  now: Date,
): ReviewDraft | null {
  let parsed: unknown;
  try {
    const raw = storage?.getItem(REVIEW_DRAFT_KEY) ?? null;
    if (raw === null) return null;
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isDraft(parsed)) return null;
  const age = now.getTime() - Date.parse(parsed.at);
  if (parsed.userId !== sheet.userId || !(age < MAX_AGE_MS)) {
    clearReviewDraft(storage);
    return null;
  }
  return parsed.shopId === sheet.shopId && parsed.receiptId === sheet.receiptId ? parsed : null;
}

/** Keeps the draft (an empty review keeps nothing); false when the phone can't store it. */
export function writeReviewDraft(storage: QueueStorage | null, draft: ReviewDraft): boolean {
  if (!storage) return false;
  try {
    if (draft.stars === 0 && draft.chips.length === 0 && draft.note.trim() === "")
      storage.removeItem(REVIEW_DRAFT_KEY);
    else storage.setItem(REVIEW_DRAFT_KEY, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}
