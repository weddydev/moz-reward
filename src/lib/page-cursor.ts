/**
 * The keyset page cursor shared by the Requests, Feedback and admin lists and the notification inbox (P2-02; moved
 * here from src/features/requests/tabs.ts at the P3-C close, L4, so src/server needn't import a feature). It arrives
 * in the URL (`?before=…`), so it is parsed as untrusted text: anything that isn't ours is the first page.
 */

/**
 * Keyset cursor: the last row's sort time exactly as Postgres printed it (microseconds kept, so no row is
 * skipped or repeated between pages) and its id, base64url encoded.
 */
export type PageCursor = { at: string; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `2026-11-28 09:14:05.123456+00` (timestamptz::text; any session zone offset). */
const PG_TIME =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?[+-](\d{2})(?::(\d{2}))?(?::(\d{2}))?$/;

/**
 * The text has Postgres's shape *and* names a real instant (P2-16): no `2026-99-99`, `25:00` or `+16` offset, which
 * `::timestamptz` refuses with 22008 (a hand-made `?before=` would be a 500, not the first page).
 */
function realPgTime(at: string): boolean {
  const m = PG_TIME.exec(at);
  if (!m) return false;
  const [y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0, oh = 0, om = 0, os = 0] = m
    .slice(1)
    .map((v) => Number(v || 0)); // an offset without minutes or seconds leaves its group undefined
  const day = new Date(Date.UTC(y, mo - 1, d));
  return (
    day.getUTCFullYear() === y &&
    day.getUTCMonth() === mo - 1 &&
    day.getUTCDate() === d &&
    h <= 23 &&
    mi <= 59 &&
    s <= 59 &&
    oh <= 15 &&
    om <= 59 &&
    os <= 59
  );
}
const CURSOR_MAX = 128;

export const encodeCursor = (c: PageCursor): string =>
  Buffer.from(`${c.at}|${c.id}`, "utf8").toString("base64url");

export function decodeCursor(value: string | string[] | undefined): PageCursor | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (!v || v.length > CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(v)) return null;
  const [at, id, ...rest] = Buffer.from(v, "base64url").toString("utf8").split("|");
  if (rest.length > 0 || at === undefined || id === undefined) return null;
  return realPgTime(at) && UUID.test(id) ? { at, id } : null;
}
