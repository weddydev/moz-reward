import "server-only";
import { createHash } from "node:crypto";
import { type CardSize, canonicalCardInput, type ShareCardInput } from "@/lib/share-cards";

/**
 * Bump when the card design changes, so every cached card (browser cache, ETag) is drawn again (P3-12).
 */
export const CARD_DESIGN_VERSION = 1;

/**
 * The cache key of a card (P3-12): SHA-256 over the design version, the size and the canonical render input
 * (which already names the kind). Same inputs → same key; any changed value → a new key. The input holds no
 * personal data (`shareCardInput`), and the key is a one-way hash of it, so it is safe as an ETag.
 */
export function cardCacheKey(input: ShareCardInput, size: CardSize): string {
  return createHash("sha256")
    .update(`v${CARD_DESIGN_VERSION}|${size}|${canonicalCardInput(input)}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}
