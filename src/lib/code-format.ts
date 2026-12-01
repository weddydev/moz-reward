import type { MemberId } from "./brand";

/**
 * Display formats of the public short codes (ARCHITECTURE §3), kept apart from `codes.ts` (which generates codes
 * with `node:crypto`) so client components can format a member ID too. `codes.ts` re-exports both.
 */

/** Display format: groups of `group` characters joined by `separator` ("K7Q42MXA", 4 → "K7Q4-2MXA"). */
export function formatCode(code: string, opts: { group: number; separator?: string }): string {
  if (!Number.isInteger(opts.group) || opts.group < 1)
    throw new RangeError("group must be a positive integer");
  const parts: string[] = [];
  for (let i = 0; i < code.length; i += opts.group) parts.push(code.slice(i, i + opts.group));
  return parts.join(opts.separator ?? "-");
}

/** "K7Q42M" → "K7Q-42M" (display only; stored without the dash). */
export function formatMemberId(code: MemberId): string {
  return formatCode(code, { group: 3 });
}
