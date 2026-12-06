import "server-only";
import { isIP } from "node:net";

/** IPv6 prefix that limits treat as one client (ISPs and hosts hand a whole /64 to one customer). */
export const IPV6_LIMIT_PREFIX = 64;

/**
 * IPv6 prefix of the aggregate bucket (P2-16 K, FOLLOWUPS 40): ISPs and hosts commonly hand one customer a /48
 * (65,536 /64s), so a sprayer rotating /64s inside it still shares this one bucket.
 */
export const IPV6_AGGREGATE_PREFIX = 48;

const MAPPED_V4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/;

/** Lower-case, without a zone id (`fe80::1%eth0`). */
const bare = (ip: string): string => ip.toLowerCase().split("%")[0] ?? "";

/**
 * The eight hextets of a real IPv6 address, zero-padded and lower-case; null for anything else (IPv4, "local",
 * "unknown", malformed) and for IPv4-mapped IPv6 (`::ffff:a.b.c.d`), which is an IPv4 client.
 */
function ipv6Groups(ip: string): string[] | null {
  if (isIP(ip) !== 6) return null;
  const lower = bare(ip);
  if (MAPPED_V4.test(lower)) return null;
  const compressed = lower.includes("::");
  const [head = "", tail = ""] = compressed ? lower.split("::") : [lower, ""];
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  // An embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) fills two groups.
  const backGroups = back.reduce((n, g) => n + (g.includes(".") ? 2 : 1), 0);
  const groups = compressed
    ? [...front, ...Array<string>(Math.max(0, 8 - front.length - backGroups)).fill("0"), ...back]
    : front;
  return groups.map((g) => g.padStart(4, "0"));
}

const prefixOf = (groups: string[], bits: number): string =>
  `${groups.slice(0, bits / 16).join(":")}::/${String(bits)}`;

/**
 * The address a per-IP limit or lock keys on (P0-19, SECURITY §6). IPv4 as is; IPv6 collapsed to its /64, so
 * an attacker can't rotate through the 2^64 addresses of their own allocation to get fresh buckets;
 * IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is the IPv4 address. Anything else ("local", "unknown") is unchanged.
 */
export function ipBucket(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const mapped = MAPPED_V4.exec(bare(ip));
  if (mapped?.[1]) return mapped[1];
  const groups = ipv6Groups(ip);
  return groups ? prefixOf(groups, IPV6_LIMIT_PREFIX) : ip;
}

/**
 * The /48 an IPv6 client's aggregate per-IP limit keys on (P2-16 K, FOLLOWUPS 40); null for IPv4, IPv4-mapped
 * IPv6, "local", "unknown" and anything malformed: those get no aggregate bucket.
 */
export function ipAggregateBucket(ip: string): string | null {
  const groups = ipv6Groups(ip);
  return groups ? prefixOf(groups, IPV6_AGGREGATE_PREFIX) : null;
}
