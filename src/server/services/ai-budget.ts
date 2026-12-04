import "server-only";
import { londonDay } from "@/lib/format-date";
import { newId } from "@/lib/id";
import type { CustomerScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError, type AppErrorCode } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { limiterRedis } from "@/server/security/rate-limit";

/**
 * What AI review help may spend (P3-02, plan `docs/phases/P3-02-plan.md` §3), on redis-queue. One script decides and
 * records a call, so parallel calls can't pass a limit. Costs are whole micro-pounds. Counters are per UK day.
 */
const CALLS_PER_DAY = 5;
const MAX_RUNNING = 10;
/** Longer than the provider's 8 s limit: only a crashed process leaves a slot to expire. */
const SLOT_MS = 15_000;
const DAY_KEYS_TTL_SEC = 48 * 60 * 60;
/** A process that dies before its outbox row is written frees the marker after this long. */
const CUT_OFF_CLAIM_SEC = 60;
const MICROS_PER_PENNY = 10_000;

const key = (name: string): string => `${env().REDIS_KEY_PREFIX}ai:${name}`;
/** `reached` when the cap was hit that day, `handled` once the worker has switched the flag off. */
const latchKey = (day: string): string => key(`latch:${day}`);

// KEYS: latch, running calls (user → slot end), calls today per user, spent today, open reservations.
// ARGV: now, slot end, user, reservation id, cost, cap, calls a day, running overall, ttl.
const RESERVE = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 'cap' end
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
if redis.call('ZSCORE', KEYS[2], ARGV[3]) then return 'running' end
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[8]) then return 'busy' end
if tonumber(redis.call('HGET', KEYS[3], ARGV[3]) or '0') >= tonumber(ARGV[7]) then return 'used' end
if tonumber(redis.call('GET', KEYS[4]) or '0') + tonumber(ARGV[5]) > tonumber(ARGV[6]) then
  redis.call('SET', KEYS[1], 'reached', 'EX', ARGV[9])
  return 'cap'
end
redis.call('INCRBY', KEYS[4], ARGV[5])
redis.call('HINCRBY', KEYS[3], ARGV[3], 1)
redis.call('HSET', KEYS[5], ARGV[4], ARGV[5])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3])
for i = 2, 5 do redis.call('EXPIRE', KEYS[i], ARGV[9]) end
return 'reserved'
`;

// KEYS: running calls, spent today, open reservations. ARGV: user, slot end, reservation id, real cost ('' = unknown).
// Works once per reservation, and frees only this call's own slot.
const SETTLE = `
local reserved = redis.call('HGET', KEYS[3], ARGV[3])
if not reserved then return 0 end
redis.call('HDEL', KEYS[3], ARGV[3])
if tonumber(redis.call('ZSCORE', KEYS[1], ARGV[1]) or '0') == tonumber(ARGV[2]) then
  redis.call('ZREM', KEYS[1], ARGV[1])
end
if ARGV[4] ~= '' then redis.call('INCRBY', KEYS[2], tonumber(ARGV[4]) - tonumber(reserved)) end
return 1
`;

export const AI_HELP_OFF = "AI help is off right now. You can type your own.";

const REFUSALS = {
  cap: ["UNAVAILABLE", AI_HELP_OFF],
  running: ["RATE_LIMITED", "Your last draft is still being written. Please wait a moment."],
  busy: ["UNAVAILABLE", "AI help is busy right now. You can type your own."],
  used: ["RATE_LIMITED", "You've used AI help 5 times today. You can type your own."],
} as const satisfies Record<string, readonly [AppErrorCode, string]>;

type Reservation = { day: string; userId: string; id: string; slotEnd: number };

async function reserve(
  userId: string,
  budget: AiBudget,
  now: Date,
): Promise<Reservation | keyof typeof REFUSALS> {
  const r = { day: londonDay(now), userId, id: newId(), slotEnd: now.getTime() + SLOT_MS };
  let answer: "reserved" | keyof typeof REFUSALS;
  try {
    answer = (await limiterRedis().eval(
      RESERVE,
      5,
      latchKey(r.day),
      key("running"),
      key(`calls:${r.day}`),
      key(`spent:${r.day}`),
      key(`open:${r.day}`),
      now.getTime(),
      r.slotEnd,
      userId,
      r.id,
      budget.worstCaseMicros,
      budget.capPence * MICROS_PER_PENNY,
      CALLS_PER_DAY,
      MAX_RUNNING,
      DAY_KEYS_TTL_SEC,
    )) as typeof answer;
  } catch (err) {
    log().error({ err }, "AI budget unavailable: call refused");
    throw new AppError("UNAVAILABLE", AI_HELP_OFF);
  }
  return answer === "reserved" ? r : answer;
}

/** Never throws: an unsettled call keeps its full cost and its slot expires. */
async function settle(r: Reservation, costMicros: number | undefined): Promise<void> {
  const known = costMicros !== undefined && Number.isSafeInteger(costMicros) && costMicros >= 0;
  try {
    await limiterRedis().eval(
      SETTLE,
      3,
      key("running"),
      key(`spent:${r.day}`),
      key(`open:${r.day}`),
      r.userId,
      r.slotEnd,
      r.id,
      known ? costMicros : "",
    );
  } catch (err) {
    log().warn({ err }, "AI budget: call not settled, its full cost stays");
  }
}

/** Asks the worker, once a day, to switch the flag off. A failed write leaves it to the next refused call. */
async function requestCutOff(scope: CustomerScope, day: string): Promise<void> {
  const marker = key(`cut-off:${day}`);
  try {
    if (!(await limiterRedis().set(marker, "1", "EX", CUT_OFF_CLAIM_SEC, "NX"))) return;
    try {
      await transaction(scope, (tx) =>
        writeOutbox(scope, tx, "notifications", "ai-cap-reached", { day }),
      );
    } catch (err) {
      await limiterRedis().del(marker);
      throw err;
    }
    await limiterRedis().expire(marker, DAY_KEYS_TTL_SEC);
  } catch (err) {
    log().error({ err, day }, "AI cap reached: switch-off not queued yet");
  }
}

export type AiBudget = { capPence: number; worstCaseMicros: number };

/**
 * Runs one provider call inside the budget, or refuses it with an `AppError` before anything is sent. The call reports
 * what it cost; a call that throws or doesn't know keeps its worst-case cost.
 */
export async function withAiBudget<T>(
  scope: CustomerScope,
  budget: AiBudget,
  call: () => Promise<{ value: T; costMicros?: number | undefined }>,
  now: Date = new Date(),
): Promise<T> {
  const reserved = await reserve(scope.userId, budget, now);
  if (typeof reserved === "string") {
    if (reserved === "cap") await requestCutOff(scope, londonDay(now));
    const [code, message] = REFUSALS[reserved];
    throw new AppError(code, message);
  }
  let costMicros: number | undefined;
  try {
    const done = await call();
    costMicros = done.costMicros;
    return done.value;
  } finally {
    await settle(reserved, costMicros);
  }
}

/** Whether the cap was reached that day and the worker hasn't dealt with it yet. */
export const aiCutOffPending = async (day: string): Promise<boolean> =>
  (await limiterRedis().get(latchKey(day))) === "reached";

/** The worker is done with that day's cut-off; true for the one run that gets to say so. Calls stay refused. */
export const finishAiCutOff = async (day: string): Promise<boolean> =>
  (await limiterRedis().set(latchKey(day), "handled", "KEEPTTL", "XX", "GET")) === "reached";
