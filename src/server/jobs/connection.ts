import "server-only";
import { Redis, type Command, type RedisOptions } from "ioredis";
import { env } from "@/server/env";

/**
 * Redis connections (P0-04, split in P0-18). Two instances, never mixed (ARCHITECTURE §6, §9):
 * - **redis-queue** (`REDIS_URL`, `noeviction`): BullMQ (producer/worker) and the rate limiter. Nothing here
 *   may ever be evicted.
 * - **redis-cache** (`REDIS_CACHE_URL`, `allkeys-lru`): the data cache and pub/sub. Filling it evicts only
 *   cache entries.
 * Workers block on Redis and retry forever (`maxRetriesPerRequest: null`, a BullMQ requirement). Producers
 * fail fast with a command deadline, so a request never hangs when Redis is down. Keys are namespaced by
 * REDIS_KEY_PREFIX (per test worker).
 */
export type ConnectionRole =
  "producer" | "worker" | "limiter" | "ratelimit" | "cache" | "subscriber";

/** Local/test default for the cache instance (infra/docker-compose.dev.yml); required elsewhere (env.ts). */
const LOCAL_CACHE_URL = "redis://:moz@localhost:6380";
export const cacheUrl = (): string => env().REDIS_CACHE_URL ?? LOCAL_CACHE_URL;

/**
 * Calls `fire` once `ms` has passed and one more event-loop turn has run, unless cancelled (the returned function).
 * The timer only queues a `setImmediate`, which runs after the poll phase: a reply that reached the socket while
 * the loop was stalled is read first (KI-324). ioredis's own `commandTimeout` fires in the timers phase, before that
 * read, so a healthy Redis lost to a busy server. Shared by the limiter's verdict (rate-limit.ts `withDeadline`)
 * and `DeadlineRedis`, so the two can't drift.
 */
export function afterLoopTurn(ms: number, fire: () => void): () => void {
  let immediate: NodeJS.Immediate | undefined;
  const timer = setTimeout(() => {
    immediate = setImmediate(fire);
  }, ms);
  return () => {
    clearTimeout(timer);
    if (immediate) clearImmediate(immediate);
  };
}

/** The `limiter` connection's command deadline (KI-324, P4-10 B; set explicitly, SECURITY §14). */
export const LIMITER_DEADLINE_MS = 750;
/** ioredis's own `commandTimeout` on `limiter` and `ratelimit`: a backstop only (a stall longer than this still loses). */
export const COMMAND_BACKSTOP_MS = 10_000;
/**
 * ioredis `socketTimeout` on the request-path roles (`limiter`, `ratelimit`, `cache`; P5-07, FOLLOWUPS L383, set
 * explicitly per SECURITY §14): a Redis that stops answering has its socket closed after 5 s without data while a
 * command waits, so commands that already timed out don't pile up in the reply queue; ioredis then reconnects.
 * Not on `worker` (BullMQ's blocking reads wait longer by design) or `subscriber` (it waits for messages).
 */
export const REQUEST_PATH_SOCKET_TIMEOUT_MS = 5_000;

type Stream = Parameters<Redis["sendCommand"]>[1];
/** Our connections keep ioredis's default (legacy) reply shapes. */
type Options = Omit<RedisOptions, "replyMapping">;
/** Commands whose deadline is armed: a command re-sent after the offline queue or a reconnect keeps its first one. */
const armed = new WeakSet<Command>();

/**
 * The `limiter` connection (guards, grants, markers: attempt-guard, step-up, redeem-guard, upload quota, the
 * download markers…; KI-324, P4-10 B, security design check 13 Dec). Every command gets its own deadline from its
 * first send (`afterLoopTurn`): a reply already in the socket wins; a Redis that hasn't answered rejects it with
 * ioredis's own "Command timed out" at ~`LIMITER_DEADLINE_MS`, so each caller's error path (fail closed or open, as
 * it chose) is unchanged. Every ioredis path (commands, pipelines and MULTI fragments, the offline-queue flush,
 * the resend after a reconnect) dispatches through `sendCommand`. A copy made with ioredis's `duplicate` would be a plain `Redis`
 * without the deadline: nothing calls it on this connection (guard test in tests/integration/limiter-connection.test.ts).
 * Not for `ratelimit`: its late-write `ZREM` needs
 * the late reply, which a rejected command would drop (it keeps `withDeadline`).
 */
export class DeadlineRedis extends Redis {
  readonly deadlineMs: number;

  constructor(target: string | Options, options: Options = {}, deadlineMs = LIMITER_DEADLINE_MS) {
    const opts: Options = { ...options, commandTimeout: COMMAND_BACKSTOP_MS };
    if (typeof target === "string") super(target, opts);
    else super({ ...target, ...opts });
    this.deadlineMs = deadlineMs;
  }

  override sendCommand(command: Command, stream?: Stream): unknown {
    const sent = super.sendCommand(command, stream);
    if (!command.isSettled && !armed.has(command)) {
      armed.add(command);
      const cancel = afterLoopTurn(this.deadlineMs, () => {
        if (!command.isSettled) command.reject(new Error("Command timed out"));
      });
      command.promise.then(cancel, cancel);
    }
    return sent;
  }
}

export function createRedis(role: ConnectionRole): Redis {
  if (role === "subscriber") {
    // P1-10: the web process's one shared pub/sub subscriber on redis-cache (ARCHITECTURE §7). It never gives
    // up: SUBSCRIBEs queue while Redis is down and ioredis re-subscribes every channel on reconnect. Streams
    // learn of the outage from the connection events (the hub sends `degraded`), not from a failed command.
    return new Redis(cacheUrl(), {
      connectionName: "moz:subscriber",
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
      autoResubscribe: true,
      connectTimeout: 2_000,
    });
  }
  if (role === "limiter" || role === "ratelimit" || role === "cache") {
    // On the request path: commands queue briefly while the connection comes up (the first request after
    // start-up must not be refused), but every command has a hard deadline so a request never hangs.
    // `ratelimit` is the sliding-window limiter's own connection: its 750 ms verdict deadline is its own
    // (LIMIT_DEADLINE_MS, rate-limit.ts: a reply that arrived during a stalled event loop wins, C-302), so the
    // 10 s here only bounds queued commands when Redis hangs; a stall longer than 10 s still loses to it
    // (DECISIONS 6 Dec "limiter deadline"). `limiter` (guards, grants, markers) is a `DeadlineRedis`: the same
    // one-loop-turn deadline per command at LIMITER_DEADLINE_MS, 10 s backstop (KI-324, DECISIONS 13 Dec).
    const options: Options = {
      connectionName: `moz:${role}`,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectTimeout: 2_000,
      socketTimeout: REQUEST_PATH_SOCKET_TIMEOUT_MS,
    };
    if (role === "limiter") return new DeadlineRedis(env().REDIS_URL, options);
    return new Redis(role === "cache" ? cacheUrl() : env().REDIS_URL, {
      ...options,
      commandTimeout: role === "cache" ? 250 : COMMAND_BACKSTOP_MS,
    });
  }
  return new Redis(env().REDIS_URL, {
    connectionName: `moz:${role}`,
    maxRetriesPerRequest: role === "worker" ? null : 1,
    enableOfflineQueue: role === "worker",
    connectTimeout: 5_000,
    // CR-M3 (C-11): an enqueue never waits more than 2 s on Redis (the outbox relay retries it later).
    ...(role === "producer" ? { commandTimeout: 2_000 } : {}),
  });
}

export const bullPrefix = (): string => `${env().REDIS_KEY_PREFIX}bull`;
