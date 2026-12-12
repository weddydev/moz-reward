import { createHash } from "node:crypto";
import { type BroadcastDraft, canonicalBroadcast } from "./broadcast-text";

/**
 * The step-up binding of one broadcast (P4-09 plan §2 decision 10, security design check SHOULD 8): the sha-256 of the
 * normalised draft's canonical form, so a grant confirmed for one title, body, time and banner length can't send
 * another. Server-side only (the composer never needs it).
 */
export const broadcastHash = (d: BroadcastDraft): string =>
  createHash("sha256").update(canonicalBroadcast(d)).digest("hex");
