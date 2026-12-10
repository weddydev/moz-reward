import { londonWeekStart } from "@/lib/time";

/**
 * The weekly Stack the Gold leaderboard's rules (P4-07, PRODUCT §12, COMPLIANCE §7). The `game_board` definer
 * applies the same rules in SQL (step C runs both over the same cases); nothing here sees another player's id.
 */

/** Control, format (bidi, zero-width, soft hyphen) characters; whitespace runs become one space. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

export function cleanName(raw: string): string {
  return raw.replace(/\s+/gu, " ").replace(INVISIBLE, "").replace(/ {2,}/gu, " ").trim();
}

const UNSAFE = /[@\p{Nd}]/u;

/**
 * How a player shows on a board: opted-in and 18+ confirmed → first word of the name + initial of its last word
 * ("Sam T."; one word → "Sam"); everyone else → "Stacker <handle>". A name that is empty once cleaned, has an `@`
 * or a digit (an email or a phone typed as a name), or whose first word is one character, shows the handle too.
 */
export function boardName(p: {
  fullName: string | null;
  isAdultConfirmed: boolean;
  handle: number;
}): string {
  const handle = `Stacker ${String(p.handle)}`;
  if (!p.isAdultConfirmed || !p.fullName) return handle;
  const name = cleanName(p.fullName);
  if (!name || UNSAFE.test(name)) return handle;
  const words = name.split(" ");
  const first = words[0] ?? "";
  if (Array.from(first).length < 2) return handle;
  const last = words.length > 1 ? (words.at(-1) ?? "") : "";
  const initial = (Array.from(last)[0] ?? "").toLocaleUpperCase("en-GB");
  return initial ? `${first} ${initial}.` : first;
}

/** The board week a game counts for: the London Monday of when it started (not when it was sent). */
export const boardWeek = (startedAt: Date): string => londonWeekStart(startedAt);

export type BoardEntry = { id: string; score: number; submittedAt: number };

/**
 * Orders a shop's weekly bests: score 0 is not listed; higher first; equal scores share a rank (1, 2, 2, 4),
 * listed by who reached it first, then session id.
 */
export function rankBoard<T extends BoardEntry>(rows: readonly T[]): (T & { rank: number })[] {
  const listed = rows
    .filter((r) => r.score >= 1)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.submittedAt - b.submittedAt ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  let rank = 0;
  let previous: number | null = null;
  return listed.map((r, i) => {
    if (r.score !== previous) rank = i + 1;
    previous = r.score;
    return { ...r, rank };
  });
}
