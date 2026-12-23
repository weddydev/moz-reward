/**
 * The same rows, starting one further along each hour (and wrapping): an hourly job that can run out of time part-way
 * through a list still reaches every row in turn, whatever the ones before it do.
 */
export function hourlyTurn<T>(rows: readonly T[], now: Date): T[] {
  if (rows.length === 0) return [];
  const start = Math.floor(now.getTime() / 3_600_000) % rows.length;
  return [...rows.slice(start), ...rows.slice(0, start)];
}
