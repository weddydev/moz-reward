import "server-only";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import {
  REVEAL_LIMITS,
  REVEAL_MESSAGES,
  REVEAL_TURNSTILE_ACTION,
  type RevealedNumber,
  type RevealOutcome,
  type RevealReason,
  revealIpDayMax,
  revealRefusal,
} from "@/lib/marketplace/reveal";
import type { CustomerScope } from "@/server/authz/scope";
import { dbFailureKind } from "@/server/db/pg-error";
import { env } from "@/server/env";
import { AppError, type AppErrorCode } from "@/server/errors";
import { log } from "@/server/log";
import { reportUnexpected } from "@/server/observability/sentry";
import { transaction } from "@/server/repos/_base";
import { revealListingSealed } from "@/server/repos/listing-reveals";
import { FieldCryptoError, openField } from "@/server/security/field-crypto";
import { fieldKeyring, listingPhoneContext } from "@/server/security/field-keys";
import { ipBucket } from "@/server/security/ip-bucket";
import {
  ipLimit,
  type Limiter,
  limit,
  limiterRedis,
  limitOrThrow,
  UNAVAILABLE_RETRY_SEC,
  userKey,
} from "@/server/security/rate-limit";
import { isTurnstileOutage, verifyTurnstile } from "@/server/security/turnstile";
import { secondsToLondonMidnight } from "./listing-limits";
import { formatUkNational } from "./phone";

/**
 * Reveal a seller's number (P4-03; PRODUCT §13; SECURITY §1 risk 4, §6; plan `docs/phases/P4-03-plan.md` §3, §9
 * MUST 1/2, SHOULD 1/4, D1, D7). In order, nothing counted until the database has said yes:
 *  1. burst limits: 10 a minute per buyer and 100 an hour per client IP (the "unknown" IP one strict bucket), both
 *     failing closed (503 + Retry-After);
 *  2. a Turnstile token, when sent, is checked once for the `reveal` action (Cloudflare down: try again, not counted);
 *  3. one Redis script on the buyer's set of listings revealed this London day (and the client IP's): a listing
 *     already in it is free (D1); 20 → refused until midnight; 60 from one IP → refused (§9 SHOULD 1); from the 6th
 *     without a verified token → the check is asked for; else the listing joins both sets. Redis down → 503 (closed);
 *  4. one transaction: `listing_reveal` decides every wall, counts again (20) and logs the reveal; on `ok` the number
 *     is opened before COMMIT with the AAD of the request's own listing id, so a number that can't be opened rolls
 *     the log row back (§9 MUST 1). Any refusal, or failure, after step 3 gives the Redis place back.
 * The number is in the answer only: never logged, cached or stored (the route answers `private, no-store`).
 */

/** A refusal the seller card acts on (`reason`): the age sheet, the security check, or a state to show. */
export class RevealRefused extends AppError {
  constructor(
    readonly reason: RevealReason | undefined,
    code: AppErrorCode,
    message: string,
    opts: { retryAfterSec?: number; fieldErrors?: Record<string, string[]> } = {},
  ) {
    super(
      code,
      message,
      opts.fieldErrors,
      opts.retryAfterSec === undefined ? {} : { retryAfterSec: opts.retryAfterSec },
    );
  }
}

const DAY_KEY_TTL_SEC = 48 * 60 * 60;
const BURST_SCOPE = "market.reveal";

/** The buyer's and the IP's day sets (exported for the E2E preset `/api/test/market-reveals-preset`). */
export const dayKeys = (userId: string, ip: string, day: string): [string, string] => [
  `${env().REDIS_KEY_PREFIX}reveals-day:${day}:${userId}`,
  `${env().REDIS_KEY_PREFIX}reveals-ip-day:${day}:${ipBucket(ip)}`,
];

// KEYS: the buyer's set of listings revealed today, the client IP's set (not touched when the IP cap is 0).
// ARGV: listing id, ttl, per-day max, free reveals before the check, verified (1|0), per-IP max (0 = none).
// Returns { verdict, added to the IP set (1|0) }.
const TAKE = `
local id = ARGV[1]
if redis.call('SISMEMBER', KEYS[1], id) == 1 then return {'repeat', 0} end
local used = redis.call('SCARD', KEYS[1])
if used >= tonumber(ARGV[3]) then return {'limit', 0} end
local ipMax = tonumber(ARGV[6])
if ipMax > 0 and redis.call('SISMEMBER', KEYS[2], id) == 0 and redis.call('SCARD', KEYS[2]) >= ipMax then
  return {'ip_limit', 0}
end
if used >= tonumber(ARGV[4]) and ARGV[5] ~= '1' then return {'check', 0} end
redis.call('SADD', KEYS[1], id)
redis.call('EXPIRE', KEYS[1], ARGV[2])
local added = 0
if ipMax > 0 then
  added = redis.call('SADD', KEYS[2], id)
  redis.call('EXPIRE', KEYS[2], ARGV[2])
end
return {'counted', added}
`;

// KEYS: the same two sets. ARGV: listing id, whether this reveal added it to the IP set (1|0).
const GIVE_BACK = `
redis.call('SREM', KEYS[1], ARGV[1])
if ARGV[2] == '1' then redis.call('SREM', KEYS[2], ARGV[1]) end
return 1
`;

/** Today's place for this listing: `giveBack` returns it when the reveal doesn't happen (no-op for a repeat). */
type RevealSlot = { giveBack: () => Promise<void> };

const NO_SLOT: RevealSlot = { giveBack: () => Promise.resolve() };

async function takeRevealSlot(input: {
  userId: string;
  listingId: string;
  ip: string;
  verified: boolean;
  now: Date;
}): Promise<RevealSlot> {
  const keys = dayKeys(input.userId, input.ip, londonDay(input.now));
  let verdict: string;
  let ipAdded: number;
  try {
    const reply = (await limiterRedis().eval(
      TAKE,
      2,
      ...keys,
      input.listingId,
      DAY_KEY_TTL_SEC,
      REVEAL_LIMITS.perDay,
      REVEAL_LIMITS.turnstileAfter,
      input.verified ? 1 : 0,
      revealIpDayMax(input.ip),
    )) as unknown[];
    [verdict, ipAdded] = [String(reply[0]), Number(reply[1])];
  } catch (err) {
    log().error({ err }, "reveal day counter unavailable: reveal refused");
    throw new AppError("UNAVAILABLE", undefined, undefined, {
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  }
  switch (verdict) {
    case "repeat":
      return NO_SLOT;
    case "counted":
      return {
        giveBack: async () => {
          try {
            await limiterRedis().eval(
              GIVE_BACK,
              2,
              ...keys,
              input.listingId,
              ipAdded === 1 ? 1 : 0,
            );
          } catch (err) {
            // The database counts today's rows again (20), so a lost refund costs this buyer one place today.
            log().warn({ err }, "reveal day counter refund failed");
          }
        },
      };
    case "limit":
      throw new RevealRefused("DAILY_LIMIT", "RATE_LIMITED", REVEAL_MESSAGES.daily, {
        retryAfterSec: secondsToLondonMidnight(input.now),
      });
    case "ip_limit":
      throw new RevealRefused("DAILY_LIMIT", "RATE_LIMITED", REVEAL_MESSAGES.ipDaily, {
        retryAfterSec: secondsToLondonMidnight(input.now),
      });
    case "check":
      throw turnstileRefusal(REVEAL_MESSAGES.check);
    default:
      log().error({ verdict }, "reveal day counter: unexpected answer, reveal refused");
      throw new AppError("UNAVAILABLE", undefined, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
  }
}

const turnstileRefusal = (message: string): RevealRefused =>
  new RevealRefused("TURNSTILE_REQUIRED", "VALIDATION", message, {
    fieldErrors: { turnstileToken: [message] },
  });

/** The number couldn't be opened (missing key, failed tag, no ciphertext): the reveal is rolled back. */
class RevealOpenError extends Error {
  constructor(readonly kind: string) {
    super(`listing number could not be opened (${kind})`);
    this.name = "RevealOpenError";
  }
}

export type RevealDeps = {
  /** `clientIp()` of the request. */
  ip: string;
  now?: Date;
  verify?: typeof verifyTurnstile;
  /** The burst limits' limiter (tests: a Redis-down or let-through limiter). */
  limiter?: Limiter;
  requestId?: string;
};

export async function revealListingNumber(
  scope: CustomerScope,
  input: { listingId: string; turnstileToken?: string | undefined },
  deps: RevealDeps,
): Promise<RevealedNumber> {
  const now = deps.now ?? new Date();
  const limiter = deps.limiter ?? limit;
  await limitOrThrow(
    { key: userKey(BURST_SCOPE, scope.userId), ...REVEAL_LIMITS.burst, onError: "closed" },
    limiter,
  );
  const perIp = ipLimit(`${BURST_SCOPE}-ip`, deps.ip, REVEAL_LIMITS.ipHour);
  if (perIp) await limitOrThrow({ ...perIp, onError: "closed" }, limiter);

  let verified = false;
  if (input.turnstileToken !== undefined) {
    const human = await (deps.verify ?? verifyTurnstile)(input.turnstileToken, deps.ip, {
      action: REVEAL_TURNSTILE_ACTION,
    });
    if (!human.ok) {
      if (human.reason === "not-configured" || isTurnstileOutage(human.reason)) {
        log().warn({ reason: human.reason }, "reveal refused: security check unavailable");
        throw new AppError("UNAVAILABLE", REVEAL_MESSAGES.checkDown, undefined, {
          retryAfterSec: UNAVAILABLE_RETRY_SEC,
        });
      }
      throw turnstileRefusal(REVEAL_MESSAGES.checkFailed);
    }
    verified = true;
  }

  const slot = await takeRevealSlot({
    userId: scope.userId,
    listingId: input.listingId,
    ip: deps.ip,
    verified,
    now,
  });

  let answer: { outcome: Exclude<RevealOutcome, "ok"> } | { outcome: "ok"; e164: string };
  try {
    answer = await transaction(scope, async (tx) => {
      const sealed = await revealListingSealed(scope, input.listingId, newId(), tx);
      if (sealed.outcome !== "ok") return { outcome: sealed.outcome };
      // §9 MUST 1: opened before COMMIT, with the AAD of the request's own listing id (never one the definer returns).
      if (!sealed.phoneEnc || !sealed.phoneKeyId) throw new RevealOpenError("missing");
      try {
        const e164 = openField(
          fieldKeyring(),
          { keyId: sealed.phoneKeyId, ciphertext: sealed.phoneEnc },
          listingPhoneContext(input.listingId),
        );
        return { outcome: "ok" as const, e164 };
      } catch (err) {
        throw new RevealOpenError(err instanceof FieldCryptoError ? err.kind : "keyring");
      }
    });
  } catch (err) {
    await slot.giveBack();
    if (err instanceof RevealOpenError) {
      // The kind only: never the ciphertext, the key id or the listing's number.
      log().error(
        { kind: err.kind },
        "reveal rolled back: the listing's number could not be opened",
      );
      reportUnexpected(new Error(`reveal: number could not be opened (${err.kind})`), {
        where: "market.reveal",
        ...(deps.requestId ? { requestId: deps.requestId } : {}),
      });
      throw new AppError("INTERNAL");
    }
    if (dbFailureKind(err) !== null) {
      throw new AppError("UNAVAILABLE", undefined, undefined, {
        retryAfterSec: UNAVAILABLE_RETRY_SEC,
      });
    }
    throw err;
  }

  if (answer.outcome !== "ok") {
    await slot.giveBack();
    const refusal = revealRefusal(answer.outcome);
    throw new RevealRefused(
      refusal.reason,
      refusal.code,
      refusal.message,
      refusal.code === "RATE_LIMITED" ? { retryAfterSec: secondsToLondonMidnight(now) } : {},
    );
  }
  return { e164: answer.e164, display: formatUkNational(answer.e164) };
}
