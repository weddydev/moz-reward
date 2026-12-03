/**
 * NFC tag IDs (P2-14, docs/phases/P2-14-plan.md §1). Each tag has its own public ID: 20 lower-case hex characters
 * (80 random bits, drawn server-side) in its URL `/t/<id>`, which lands on the shop's page with `src=nfc`.
 * Shared by the server (batches, the `/t/` page, the sheet) and the admin UI (display).
 */

import { normaliseShopCode } from "./codes";
import type { ShopCode } from "./brand";

export const TAG_ID_LENGTH = 20;
const TAG_ID = /^[0-9a-f]{20}$/;

/** True for a well-formed tag ID (never touches the database: anything else is a 404 straight away). */
export const isTagPublicId = (value: string): boolean => TAG_ID.test(value);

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

/** Batch limits (the `nfc_tag_batches_size` CHECK, drizzle/0059). */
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
