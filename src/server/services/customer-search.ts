import "server-only";
import type { MemberId } from "@/lib/brand";
import { normaliseMemberId } from "@/lib/codes";
import { parseUkMobile } from "@/server/services/phone";

/**
 * The Customers search box (P2-03, PRODUCT §14). One box searches by name, member ID or phone:
 * - a full UK mobile is looked up only through the blind index (HMAC of its E.164 form): exact number, never a
 *   prefix scan and never plaintext (phones are sealed);
 * - anything else matches names (contains, case-insensitive, `% _ \` escaped so they match themselves) and, when
 *   it reads as a member ID, that member ID exactly. A six-letter name like "Hassan" is also a valid member ID,
 *   so both are tried.
 */

export const SEARCH_MAX = 80;

export type CustomerSearch =
  | { kind: "phone"; phoneHash: string }
  | { kind: "text"; namePattern: string; memberId: MemberId | null };

/** Escapes LIKE's wildcards and its escape character (`ESCAPE '\'`). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function parseCustomerSearch(
  input: string,
  blindIndex: (e164: string) => string,
): CustomerSearch | null {
  const q = input.trim().slice(0, SEARCH_MAX);
  if (!q) return null;
  const phone = parseUkMobile(q);
  if (phone.ok) return { kind: "phone", phoneHash: blindIndex(phone.e164) };
  return { kind: "text", namePattern: `%${escapeLike(q)}%`, memberId: normaliseMemberId(q) };
}
