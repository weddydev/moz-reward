/** A row the arrival rule needs: its id and when the member asked (ISO, so strings compare in time order). */
export type ArrivalRow = { id: string; requestedIso: string };

/**
 * DESIGN §8.7: the ids in `next` that arrived live since `before` (P2-A close code review M1). A row is fresh when
 * it was not in the list before and was not asked earlier than every row seen then: an older row that only came
 * into a newest-first page because another left it (Requests board) is not an arrival. Diff the whole loaded list
 * and pass `shown` when only its first rows are drawn (the Overview's five of an oldest-first list), so a row that
 * moves up into view is not one either.
 */
export function freshArrivals(
  before: readonly ArrivalRow[],
  next: readonly ArrivalRow[],
  shown: number = next.length,
): string[] {
  const seen = new Set(before.map((r) => r.id));
  const oldest = before.reduce<string | null>(
    (min, r) => (min === null || r.requestedIso < min ? r.requestedIso : min),
    null,
  );
  return next
    .slice(0, shown)
    .filter((r) => !seen.has(r.id) && (oldest === null || r.requestedIso >= oldest))
    .map((r) => r.id);
}
