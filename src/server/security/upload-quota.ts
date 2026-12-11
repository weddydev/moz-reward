import "server-only";
import { addLondonDays, londonDate, londonDayStart } from "@/lib/time";
import { env } from "@/server/env";
import { log } from "@/server/log";
import { limiterRedis } from "@/server/security/rate-limit";
import type { Redis } from "ioredis";

/**
 * A customer's daily upload quota (P4-02; SECURITY §6 "Upload URL requests", §8). Counted per account per UK day,
 * in files and in bytes, when a presigned PUT is issued: the bytes are the declared size the URL signs, so a URL
 * that is never used still counts. One Lua script checks both budgets and adds to them atomically, so parallel
 * requests can't overshoot. The key is the account plus the London date (a new day is a new key) and outlives the
 * day by a day at least (48 h), so a slow clock or a DST day can't reset it early.
 *
 * Keys live on the limiter connection (redis-queue: noeviction, AOF), so a cache flush can't reset a quota. Redis
 * down → `UploadQuotaUnavailable`: the route answers 503 and issues nothing (fails closed: every URL is a write into
 * our storage).
 */
export const UPLOAD_QUOTA = {
  /** Files per customer per UK day: 3 new listings (15 photos) twice over. */
  files: 30,
  /** Bytes per customer per UK day: 15 photos at the 8 MB cap (120 MB) and half as much again. */
  bytes: 180 * 1024 * 1024,
  /** A day's key lives at least this long (the day plus one). */
  keyTtlSec: 48 * 60 * 60,
} as const;

export type UploadQuotaDecision =
  | { kind: "ok"; files: number; bytes: number }
  | { kind: "over"; reason: "files" | "bytes"; retryAfterSec: number };

export class UploadQuotaUnavailable extends Error {
  constructor(cause: unknown) {
    super("upload quota unavailable", { cause });
    this.name = "UploadQuotaUnavailable";
  }
}

// KEYS[1] hash {f: files, b: bytes}. ARGV: size, max files, max bytes, ttl ms. Returns {ok(0|1), files, bytes}:
// after the add when ok, as they stand when refused (a refusal adds nothing).
const RESERVE = `
local f = tonumber(redis.call('HGET', KEYS[1], 'f') or '0')
local b = tonumber(redis.call('HGET', KEYS[1], 'b') or '0')
local size = tonumber(ARGV[1])
if f + 1 > tonumber(ARGV[2]) or b + size > tonumber(ARGV[3]) then return {0, f, b} end
redis.call('HINCRBY', KEYS[1], 'f', 1)
redis.call('HINCRBY', KEYS[1], 'b', size)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return {1, f + 1, b + size}
`;

/** The account's quota key for the UK day that contains `nowMs`. */
export const uploadQuotaKey = (userId: string, nowMs: number): string =>
  `${env().REDIS_KEY_PREFIX}uq:user:${userId}:${londonDate(new Date(nowMs))}`;

/** Whole seconds from `nowMs` to the next London midnight (at least 1; a DST day is 23 or 25 h long). */
export function secondsToLondonMidnight(nowMs: number): number {
  const next = londonDayStart(addLondonDays(londonDayStart(new Date(nowMs)), 1)).getTime();
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

/**
 * Counts one upload of `size` bytes against the account's quota for today (UK), or refuses it with the seconds
 * until the next London midnight. Throws `UploadQuotaUnavailable` when Redis doesn't answer.
 */
export async function reserveUploadQuota(args: {
  userId: string;
  size: number;
  /** Injectable clock (ms) for tests. */
  now?: number;
  redis?: Redis;
  quota?: { files: number; bytes: number };
}): Promise<UploadQuotaDecision> {
  const { userId, size, now = Date.now(), redis = limiterRedis(), quota = UPLOAD_QUOTA } = args;
  let reply: [number, number, number];
  try {
    reply = (await redis.eval(
      RESERVE,
      1,
      uploadQuotaKey(userId, now),
      size,
      quota.files,
      quota.bytes,
      UPLOAD_QUOTA.keyTtlSec * 1000,
    )) as [number, number, number];
  } catch (err) {
    log().error({ err, guard: "upload-quota" }, "upload quota unavailable");
    throw new UploadQuotaUnavailable(err);
  }
  const [ok, files, bytes] = reply;
  if (ok === 1) return { kind: "ok", files, bytes };
  return {
    kind: "over",
    reason: files + 1 > quota.files ? "files" : "bytes",
    retryAfterSec: secondsToLondonMidnight(now),
  };
}
