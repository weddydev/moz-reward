/**
 * NFC tag IDs (P2-14, docs/phases/P2-14-plan.md §1). Each tag has its own public ID: 20 lower-case hex characters
 * (80 random bits, drawn server-side) in its URL `/t/<id>`, which lands on the shop's page with `src=nfc`.
 * Shared by the server (batches, the `/t/` page, the sheet) and the admin UI (display).
 */

import { z } from "zod";
import { normaliseShopCode } from "./code-format";
import type { ShopCode } from "./brand";

export const TAG_ID_LENGTH = 20;
const TAG_ID = /^[0-9a-f]{20}$/;

/** True for a well-formed tag ID (never touches the database: anything else is a 404 straight away). */
export const isTagPublicId = (value: string): boolean => TAG_ID.test(value);

/** A fresh tag ID: 80 bits from the platform's CSPRNG (Web Crypto, also in Node), as lower-case hex. */
export function newTagPublicId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TAG_ID_LENGTH / 2));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A tag ID as people read it on a sheet or a screen: five groups of four (`1a2b-3c4d-…`). */
export function formatTagId(id: string): string {
  return id.match(/.{1,4}/g)?.join("-") ?? id;
}

/** `04A23B…` → `04:A2:3B:…`, the way a phone's NFC reader shows a hardware UID. */
export const tagIdLabel = (uid: string): string => uid.match(/.{1,2}/g)?.join(":") ?? uid;

/** How a tag is named to people: its hardware UID when recorded, else its tag ID. */
export const tagLabel = (tag: { tagUid: string | null; publicId: string }): string =>
  tag.tagUid ? tagIdLabel(tag.tagUid) : formatTagId(tag.publicId);

/** The tag's URL: what its NFC sticker is programmed with and what its QR on the batch sheet encodes. */
export function tagUrl(id: string, appUrl: string): string {
  if (!isTagPublicId(id)) throw new RangeError("not a tag ID");
  return new URL(`/t/${id}`, appUrl).toString();
}

/** Batch limits (the `nfc_tag_batches_size` CHECK, drizzle/0063). */
export const BATCH_LIMITS = { maxShops: 100, maxTagsPerShop: 50, maxTotal: 500 } as const;

export type ShopCodeList = {
  /** Normalised codes, in the order typed, each once. */
  codes: ShopCode[];
  /** What was typed for entries that can't be a shop code. */
  invalid: string[];
  /** Codes typed more than once (normalised). */
  duplicates: ShopCode[];
};

/**
 * The shops of a new batch as the admin typed them: shop codes separated by commas, spaces or new lines (dashes
 * and case don't matter, `normaliseShopCode`). Duplicates and malformed entries are reported, never dropped
 * silently: the action refuses the batch until the list is clean.
 */
export function parseShopCodes(text: string): ShopCodeList {
  const codes: ShopCode[] = [];
  const invalid: string[] = [];
  const duplicates: ShopCode[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    if (!raw) continue;
    const code = normaliseShopCode(raw);
    if (!code) invalid.push(raw.slice(0, 20));
    else if (codes.includes(code)) {
      if (!duplicates.includes(code)) duplicates.push(code);
    } else codes.push(code);
  }
  return { codes, invalid, duplicates };
}

/** What the new-batch form says about a refused field, in plain words (never Zod's own text; P2-C close QA). */
export const TAG_BATCH_MESSAGES = {
  shopsTooLong: "That list is too long. Paste at most 100 shop codes.",
  tagsPerShop: `Enter a whole number of tags from 1 to ${String(BATCH_LIMITS.maxTagsPerShop)}.`,
} as const;

/** The admin's new batch (P2-14): shop codes as typed (parsed by `parseShopCodes`) and tags per shop. */
export const TAG_BATCH_INPUT = z
  .object({
    shops: z.string().max(2000, TAG_BATCH_MESSAGES.shopsTooLong),
    tagsPerShop: z.coerce
      .number({ error: TAG_BATCH_MESSAGES.tagsPerShop })
      .int(TAG_BATCH_MESSAGES.tagsPerShop)
      .min(1, TAG_BATCH_MESSAGES.tagsPerShop)
      .max(BATCH_LIMITS.maxTagsPerShop, TAG_BATCH_MESSAGES.tagsPerShop),
  })
  .strict();

/** Mark a batch's tags (or one shop's tags of it) shipped or active. */
export const MARK_TAGS_INPUT = z
  .object({
    batchId: z.uuid(),
    shopId: z.uuid().nullable(),
    to: z.enum(["shipped", "active"]),
  })
  .strict();

/** One open replacement task; "mark sent" also names the spare tag being posted. */
export const TASK_INPUT = z.object({ taskId: z.uuid() }).strict();
export const SEND_REPLACEMENT_INPUT = z.object({ taskId: z.uuid(), tagId: z.uuid() }).strict();

/**
 * P2-16 (P2-C close code review L1): a batch still "generating" this long after it was made (or last regenerated)
 * is stuck: its job was skipped (its producer lost owner/support) or lost. An admin owner/support may then
 * "Regenerate" it under their own name. The database guard enforces the same 10 minutes.
 */
export const REGENERATE_AFTER_MIN = 10;

/** True when a batch may be regenerated: still generating, untouched for `REGENERATE_AFTER_MIN` minutes. */
export function isStuckBatch(
  batch: { status: "generating" | "ready"; updatedAt: Date },
  now: Date,
): boolean {
  return (
    batch.status === "generating" &&
    now.getTime() - batch.updatedAt.getTime() >= REGENERATE_AFTER_MIN * 60_000
  );
}

/** One batch, for "Regenerate" (P2-16). */
export const REGENERATE_BATCH_INPUT = z.object({ batchId: z.uuid() }).strict();

/** The page's status poll (P2-16, P2-C close code review L2): at most this many batch ids per call. */
export const BATCH_STATUS_MAX_IDS = 20;
export const BATCH_STATUS_INPUT = z
  .object({ ids: z.array(z.uuid()).min(1).max(BATCH_STATUS_MAX_IDS) })
  .strict();
