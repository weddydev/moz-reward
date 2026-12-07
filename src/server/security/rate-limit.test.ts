import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLimiter,
  humanWait,
  IPV6_AGGREGATE_FACTOR,
  ipAggregateKey,
  ipKey,
  ipLimit,
  LIMIT_DEADLINE_MS,
  type LimitResult,
  verdictOf,
} from "./rate-limit";
import type { Redis } from "ioredis";

describe("[P0-19] ipLimit: per-IP limit policy (SECURITY §6)", () => {
  const spec = { max: 20, windowSec: 3600 };

  it("a real address gets its own bucket with the full allowance", () => {
    expect(ipLimit("s", "203.0.113.7", spec)).toEqual({
      key: ipKey("s", "203.0.113.7"),
      max: 20,
      windowSec: 3600,
    });
  });

  it("'unknown' is one shared bucket with a quarter of the allowance (at least 1)", () => {
    expect(ipLimit("s", "unknown", spec)).toEqual({
      key: ipKey("s", "unknown"),
      max: 5,
      windowSec: 3600,
    });
    expect(ipLimit("s", "unknown", { max: 3, windowSec: 60 })?.max).toBe(1);
  });

  it("'local' (no trusted proxy; local/test only) skips the per-IP limit", () => {
    expect(ipLimit("s", "local", spec)).toBeNull();
  });
});

describe("[P0-19] humanWait: wait times read naturally", () => {
  it.each([
    [1, "a minute"],
    [60, "a minute"],
    [61, "2 minutes"],
    [59 * 60, "59 minutes"],
    [60 * 60, "an hour"],
    [60 * 60 + 1, "2 hours"],
  ])("%i s → %s", (sec, text) => {
    expect(humanWait(sec)).toBe(text);
  });
});

describe("[P0-19] per-IP keys collapse IPv6 to its /64", () => {
  it("addresses in one /64 share a limit; another /64 and IPv4 keep their own", () => {
    const key = ipKey("s", "2001:db8:1:2::1");
    expect(ipKey("s", "2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(key);
    expect(ipLimit("s", "2001:db8:1:2:ffff::9", { max: 5, windowSec: 60 })?.key).toBe(key);
    expect(ipKey("s", "2001:db8:1:3::1")).not.toBe(key);
    expect(ipKey("s", "203.0.113.7")).toBe("s:ip:203.0.113.7");
  });
});

describe("[P2-16] the limiter's own 750 ms deadline (C-302, KI-324)", () => {
  type Reply = [number, number, number];
  /** A fake limiter connection whose eval the test settles by hand. */
  function fakeRedis(): {
    redis: Redis;
    zrem: ReturnType<typeof vi.fn>;
    settle: { resolve: (r: Reply) => void; reject: (e: Error) => void };
  } {
    const settle = {
      resolve: (_: Reply): void => undefined,
      reject: (_: Error): void => undefined,
    };
    const zrem = vi.fn(() => Promise.resolve(1));
    const redis = {
      eval: () =>
        new Promise<Reply>((resolve, reject) => {
          settle.resolve = resolve;
          settle.reject = reject;
        }),
      zrem,
    } as unknown as Redis;
    return { redis, zrem, settle };
  }
  const opts = { key: "join:ip:x", max: 3, windowSec: 60, now: 1_800_000_000_000 } as const;
  /** Past the deadline: the timer fires, then the deferred verdict runs one turn later. */
  const pastDeadline = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(LIMIT_DEADLINE_MS);
    await vi.runOnlyPendingTimersAsync();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("no reply by the deadline: closed refuses and open admits, both degraded; no timer is left", async () => {
    expect(LIMIT_DEADLINE_MS).toBe(750);
    for (const onError of ["closed", "open"] as const) {
      const { redis } = fakeRedis();
      let verdict: LimitResult | null = null;
      void createLimiter(redis)({ ...opts, onError }).then((r) => (verdict = r));
      await vi.advanceTimersByTimeAsync(749);
      expect(verdict).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(verdict).toBeNull(); // the timer fired; the verdict waits one turn for a reply already read
      await vi.runOnlyPendingTimersAsync();
      expect(verdict).toEqual({
        ok: onError === "open",
        remaining: 0,
        resetAt: new Date(opts.now + 60_000),
        degraded: true,
      });
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("a reply before the deadline wins and clears the timer", async () => {
    const { redis, settle } = fakeRedis();
    const p = createLimiter(redis)({ ...opts, onError: "closed" });
    await vi.advanceTimersByTimeAsync(10);
    settle.resolve([1, 1, opts.now]);
    expect(await p).toEqual({ ok: true, remaining: 2, resetAt: new Date(opts.now + 60_000) });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a reply that lands once the timer has fired but before the verdict still wins (deferred one turn)", async () => {
    const { redis, settle } = fakeRedis();
    const p = createLimiter(redis)({ ...opts, onError: "closed" });
    // The timer fires (a stalled loop: the reply is already in the socket); the verdict waits one turn.
    vi.advanceTimersToNextTimer();
    settle.resolve([1, 1, opts.now]);
    await vi.runAllTimersAsync();
    expect((await p).ok).toBe(true);
    expect((await p).degraded).toBeUndefined();
  });

  it("a refused attempt whose write lands late is taken back out (blocked attempts are never recorded)", async () => {
    const closed = fakeRedis();
    const r = await (async () => {
      const p = createLimiter(closed.redis)({ ...opts, onError: "closed" });
      await pastDeadline();
      return p;
    })();
    expect(r.ok).toBe(false);
    closed.settle.resolve([1, 1, opts.now]);
    await vi.advanceTimersByTimeAsync(0);
    expect(closed.zrem).toHaveBeenCalledTimes(1);
    const [zkey, member] = closed.zrem.mock.calls[0] as unknown as [string, string];
    expect(zkey).toMatch(/rl:join:ip:x$/);
    expect(member).toMatch(new RegExp(`^${String(opts.now)}:[0-9a-f-]{36}$`));

    // An admitted ("open") attempt stays counted; a late refusal needs no undo.
    for (const [onError, ok] of [
      ["open", 1],
      ["closed", 0],
    ] as const) {
      const f = fakeRedis();
      const p = createLimiter(f.redis)({ ...opts, onError });
      await pastDeadline();
      await p;
      f.settle.resolve([ok, 1, opts.now]);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.zrem).not.toHaveBeenCalled();
    }
  });

  it("an eval that fails before the deadline is degraded as before; one that fails after it is no unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const early = fakeRedis();
      const p = createLimiter(early.redis)({ ...opts, onError: "closed" });
      early.settle.reject(new Error("Connection is closed."));
      expect(await p).toMatchObject({ ok: false, degraded: true });

      const late = fakeRedis();
      const q = createLimiter(late.redis)({ ...opts, onError: "closed" });
      await pastDeadline();
      await q;
      late.settle.reject(new Error("Command timed out"));
      await vi.advanceTimersByTimeAsync(0);
      await new Promise((r) => {
        process.nextTick(r);
      });
      expect(unhandled).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

describe("[P2-16] IPv6 per-IP limits also count against the client's /48 (FOLLOWUPS 40)", () => {
  const spec = { max: 5, windowSec: 60 };

  it("an IPv6 address gets its /64 bucket plus a /48 aggregate at 10× the allowance", () => {
    expect(IPV6_AGGREGATE_FACTOR).toBe(10);
    expect(ipLimit("s", "2001:db8:1:2::9", spec)).toEqual({
      key: "s:ip:2001:0db8:0001:0002::/64",
      max: 5,
      windowSec: 60,
      aggregate: { key: "s:ip48:2001:0db8:0001::/48", max: 50 },
    });
    // Another /64 in the same /48: its own bucket, the same aggregate.
    const other = ipLimit("s", "2001:db8:1:3::9", spec);
    expect(other?.key).not.toBe(ipKey("s", "2001:db8:1:2::9"));
    expect(other?.aggregate?.key).toBe(ipAggregateKey("s", "2001:db8:1:2::9"));
  });

  it("IPv4, IPv4-mapped IPv6, 'unknown' and malformed input get no aggregate bucket", () => {
    expect(ipLimit("s", "203.0.113.7", spec)).toEqual({
      key: "s:ip:203.0.113.7",
      max: 5,
      windowSec: 60,
    });
    expect(ipLimit("s", "::ffff:203.0.113.7", spec)).toEqual({
      key: "s:ip:203.0.113.7",
      max: 5,
      windowSec: 60,
    });
    expect(ipLimit("s", "unknown", spec)?.aggregate).toBeUndefined();
    expect(ipLimit("s", "2001:db8:::1", spec)?.aggregate).toBeUndefined();
    expect(ipAggregateKey("s", "203.0.113.7")).toBeNull();
  });

  describe("verdictOf: the decision from a two-bucket reply", () => {
    const now = 1_800_000_000_000;
    const windowMs = 60_000;
    const agg = { max: 50 };

    it("without an aggregate, unchanged: remaining from the one bucket, reset from its oldest hit", () => {
      expect(verdictOf([1, 2, now], 5, windowMs)).toEqual({
        ok: true,
        remaining: 3,
        resetAt: new Date(now + windowMs),
      });
    });

    it("admitted: remaining is the smaller room of the two buckets", () => {
      expect(verdictOf([1, 1, now, 48, now - 5_000], 5, windowMs, agg)).toMatchObject({
        ok: true,
        remaining: 2,
      });
      expect(verdictOf([1, 1, now, 10, now - 5_000], 5, windowMs, agg).remaining).toBe(4);
    });

    it("refused by the /48 while the /64 has room: no room left, reset when the /48's oldest hit expires", () => {
      expect(verdictOf([0, 0, now, 50, now - 30_000], 5, windowMs, agg)).toEqual({
        ok: false,
        remaining: 0,
        resetAt: new Date(now - 30_000 + windowMs),
      });
    });

    it("refused by the /64 alone: reset from the /64's oldest hit", () => {
      expect(verdictOf([0, 5, now - 10_000, 20, now - 40_000], 5, windowMs, agg)).toEqual({
        ok: false,
        remaining: 0,
        resetAt: new Date(now - 10_000 + windowMs),
      });
    });

    it("both full: reset when both have room again (the later of the two)", () => {
      expect(verdictOf([0, 5, now - 50_000, 50, now - 20_000], 5, windowMs, agg).resetAt).toEqual(
        new Date(now - 20_000 + windowMs),
      );
      expect(verdictOf([0, 5, now - 10_000, 50, now - 20_000], 5, windowMs, agg).resetAt).toEqual(
        new Date(now - 10_000 + windowMs),
      );
    });
  });

  it("the limiter sends both keys to one script call and takes a late refused write out of both", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] });
    try {
      const calls: unknown[][] = [];
      let resolve: (r: [number, number, number, number, number]) => void = () => undefined;
      const zrem = vi.fn(() => Promise.resolve(1));
      const redis = {
        eval: (...args: unknown[]) => {
          calls.push(args);
          return new Promise((r) => {
            resolve = r;
          });
        },
        zrem,
      } as unknown as Redis;
      const now = 1_800_000_000_000;
      const opts = ipLimit("s", "2001:db8:1:2::9", spec);
      if (!opts) throw new Error("expected a per-IP limit");
      const p = createLimiter(redis)({ ...opts, now, onError: "closed" });
      const [, numKeys, key, aggKey, , , max, aggMax, member] = calls[0] ?? [];
      expect(numKeys).toBe(2);
      expect(key).toMatch(/rl:s:ip:2001:0db8:0001:0002::\/64$/);
      expect(aggKey).toMatch(/rl:s:ip48:2001:0db8:0001::\/48$/);
      expect([max, aggMax]).toEqual([5, 50]);
      // Past the deadline: closed refuses; the write that lands late admitted it, so it comes out of both.
      await vi.advanceTimersByTimeAsync(LIMIT_DEADLINE_MS);
      await vi.runOnlyPendingTimersAsync();
      expect(await p).toMatchObject({ ok: false, degraded: true });
      resolve([1, 1, now, 1, now]);
      await vi.advanceTimersByTimeAsync(0);
      expect(zrem.mock.calls).toEqual([
        [key, member],
        [aggKey, member],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
