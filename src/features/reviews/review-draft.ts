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
/** Counted from the last change: each edit writes the draft again. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A stored draft out of these bounds is not the sheet's own: dropped (P3-14 L security review LOW-3). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHIPS = 20;
const MAX_CHIP_LENGTH = 64;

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
    UUID.test(d.key) &&
    isScore(d.stars) &&
    Array.isArray(d.chips) &&
    d.chips.length <= MAX_CHIPS &&
    d.chips.every((c) => typeof c === "string" && c.length <= MAX_CHIP_LENGTH) &&
    typeof d.note === "string" &&
    d.note.length <= NOTE_MAX &&
    (d.ownWords === null || (typeof d.ownWords === "string" && d.ownWords.length <= NOTE_MAX))
  );
};

export function clearReviewDraft(storage: QueueStorage | null): void {
  try {
    storage?.removeItem(REVIEW_DRAFT_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/**
 * Written within the last day and not in the future: a draft dated ahead of the phone's clock is not one this sheet
 * wrote (P4-10 criterion 13), and an unreadable date fails both comparisons.
 */
function isFresh(d: ReviewDraft, now: Date): boolean {
  const age = now.getTime() - Date.parse(d.at);
  return age >= 0 && age < MAX_AGE_MS;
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
  if (parsed.userId !== sheet.userId || !isFresh(parsed, now)) {
    clearReviewDraft(storage);
    return null;
  }
  return parsed.shopId === sheet.shopId && parsed.receiptId === sheet.receiptId ? parsed : null;
}

/**
 * Leaves the draft only if it is `userId`'s and fresh (the signed-in account's load, with `keepOwnQueue`): another
 * account's note, or one left by a tab that died with the sheet open, doesn't wait on a shared phone for the sheet to
 * open again (P3-14 L security review LOW-2).
 */
export function keepOwnReviewDraft(storage: QueueStorage | null, userId: string, now: Date): void {
  let parsed: unknown;
  try {
    const raw = storage?.getItem(REVIEW_DRAFT_KEY) ?? null;
    if (raw === null) return;
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const own = isDraft(parsed) && parsed.userId === userId && isFresh(parsed, now);
  if (!own) clearReviewDraft(storage);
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
