import "server-only";

/**
 * Staging-only load-test IP exemption (P2-16 step N; F1 verdict "N load-test IP", design check 7 Dec, H-83).
 * Pure helpers (no env, no logging): env.ts validates `LOAD_TEST_IP` / `LOAD_TEST_UNTIL` with them, and the
 * limiter (rate-limit.ts) asks `loadTestExempt` after a real Redis refusal. Nothing here ever prints an address.
 *
 * Only the per-IP limits of public, fail-open reads the load run reaches are exemptible (`LOAD_TEST_SCOPES`):
 * never auth, sign-in mail, registration, recovery, downloads, a server action's own limit or any per-user/per-shop
 * key. The page scopes (`offers-pages`, `market-pages`) are the proxy's per-request counters for every request under
 * their paths, so a server-action POST to `/offers/*` or `/market/*` from the load IP skips that page counter too;
 * the action keeps every limit of its own (step F security review LOW 2: the comment, not the behaviour, was wrong).
 */

/**
 * The `ipLimit` scopes the exemption may skip (shop lookup also covers `/t/<id>`). Never add auth/action scopes.
 * `market-pages` (P4-10 F, FOLLOWUPS L300): the Market's pages, a fail-open public read like the offers pages; the
 * reveal's own per-IP limits (`market.reveal-ip`, the day set) stay: they guard sellers' numbers.
 */
export const LOAD_TEST_SCOPES: ReadonlySet<string> = new Set([
  "shop-lookup",
  "offers-pages",
  "market-pages",
  "sse",
  "member-qr",
]);

/** The furthest ahead LOAD_TEST_UNTIL may be at boot. */
export const LOAD_TEST_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)$/;

/** The four octets of a strict dotted quad (no leading zeros, no spaces, no CIDR), else null. */
function octets(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4 || !parts.every((p) => OCTET.test(p))) return null;
  return parts.map(Number);
}

// Not public (RFC 6890 special-purpose and friends): [first address as 32-bit int, prefix length].
const NON_PUBLIC: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const toInt = (o: readonly number[]): number =>
  ((o[0] ?? 0) * 2 ** 24 + (o[1] ?? 0) * 2 ** 16 + (o[2] ?? 0) * 2 ** 8 + (o[3] ?? 0)) >>> 0;

const RANGES = NON_PUBLIC.map(([start, bits]) => {
  const base = toInt(octets(start) ?? []);
  const size = 2 ** (32 - bits);
  return { from: base, to: base + size - 1 };
});

/** True for exactly one public IPv4 address in strict dotted-quad form. */
export function isPublicIpv4(value: string): boolean {
  const o = octets(value);
  if (!o) return false;
  const n = toInt(o);
  return !RANGES.some((r) => n >= r.from && n <= r.to);
}

const ISO_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * An ISO-8601 instant with an explicit zone (`Z` or `±hh:mm`) as epoch ms, else null. The calendar fields must
 * round-trip (no `2026-02-30`, no hour 24).
 */
export function parseLoadTestUntil(value: string): number | null {
  const m = ISO_WITH_ZONE.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, zone] = m;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  // Round-trip the wall-clock fields in the stated zone.
  const offsetMin =
    zone === "Z"
      ? 0
      : (zone?.startsWith("-") ? -1 : 1) *
        (Number(zone?.slice(1, 3)) * 60 + Number(zone?.slice(4, 6)));
  if (Math.abs(offsetMin) > 14 * 60) return null;
  const wall = new Date(ms + offsetMin * 60_000);
  const same =
    wall.getUTCFullYear() === Number(y) &&
    wall.getUTCMonth() + 1 === Number(mo) &&
    wall.getUTCDate() === Number(d) &&
    wall.getUTCHours() === Number(h) &&
    wall.getUTCMinutes() === Number(mi) &&
    wall.getUTCSeconds() === Number(s ?? 0);
  return same ? ms : null;
}

export type LoadTestEnv = {
  APP_ENV: string;
  LOAD_TEST_IP?: string | undefined;
  /** Epoch ms (env.ts parses the ISO value). */
  LOAD_TEST_UNTIL?: number | undefined;
};

/** The exemption is on: staging, both values set, and `now` before UNTIL (checked per call: no restart needed). */
export function loadTestActive(e: LoadTestEnv, now: number): boolean {
  return (
    e.APP_ENV === "staging" &&
    e.LOAD_TEST_IP !== undefined &&
    e.LOAD_TEST_UNTIL !== undefined &&
    now < e.LOAD_TEST_UNTIL
  );
}

/**
 * Whether a refused per-IP hit of `scope` from `ip` (clientIp()'s output) may be let through: the scope is
 * exemptible, `ip` is exactly LOAD_TEST_IP, and the exemption is active at `now`.
 */
export function loadTestExempt(e: LoadTestEnv, scope: string, ip: string, now: number): boolean {
  return LOAD_TEST_SCOPES.has(scope) && loadTestActive(e, now) && ip === e.LOAD_TEST_IP;
}
