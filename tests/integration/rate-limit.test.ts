import { createServer, type AddressInfo, type Socket } from "node:net";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { createRedis } from "@/server/jobs/connection";
import { log } from "@/server/log";
import { checkLandingLimit } from "@/server/security/landing-limit";
import {
  closeLimiter,
  createLimiter,
  flushLoadTestSkips,
  ipAggregateKey,
  ipKey,
  ipLimit,
  limit,
  limiterKey,
  limitOrThrow,
  type Limiter,
  type LimitResult,
  tooManyRequests,
  userKey,
} from "@/server/security/rate-limit";
import { scanKeys } from "../support/redis-keys";

const redis = createRedis("limiter");
const limiter = createLimiter(redis);
const key = (): string => `test:${newId()}`;
const T0 = Date.UTC(2026, 10, 9, 12, 0, 0);

afterAll(async () => {
  await redis.quit();
  await closeLimiter();
});

describe("[P0-05] sliding-window rate limiter (real Redis)", () => {
  it("allows up to max, then blocks; remaining counts down", async () => {
    const k = key();
    const results = [];
    for (let i = 0; i < 4; i++)
      results.push(
        await limiter({ key: k, max: 3, windowSec: 60, now: T0 + i, onError: "closed" }),
      );
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
  });

  it("recovers after the window and reports when", async () => {
    const k = key();
    for (let i = 0; i < 2; i++)
      await limiter({ key: k, max: 2, windowSec: 10, now: T0, onError: "closed" });
    const blocked = await limiter({
      key: k,
      max: 2,
      windowSec: 10,
      now: T0 + 9_999,
      onError: "closed",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.resetAt.getTime()).toBe(T0 + 10_000);
    expect(
      (await limiter({ key: k, max: 2, windowSec: 10, now: T0 + 10_001, onError: "closed" })).ok,
    ).toBe(true);
  });

  it("slides: only hits inside the last window count", async () => {
    const k = key();
    for (let i = 0; i < 3; i++)
      await limiter({ key: k, max: 5, windowSec: 10, now: T0, onError: "closed" });
    for (let i = 0; i < 2; i++)
      await limiter({ key: k, max: 5, windowSec: 10, now: T0 + 6_000, onError: "closed" });
    expect(
      (await limiter({ key: k, max: 5, windowSec: 10, now: T0 + 9_000, onError: "closed" })).ok,
    ).toBe(false);
    // The 3 hits at T0 have left the window; the 2 at T0+6s still count.
    const later = await limiter({
      key: k,
      max: 5,
      windowSec: 10,
      now: T0 + 10_500,
      onError: "closed",
    });
    expect(later).toMatchObject({ ok: true, remaining: 2 });
  });

  it("blocked attempts are not recorded, so hammering does not extend the lockout", async () => {
    const k = key();
    await limiter({ key: k, max: 1, windowSec: 10, now: T0, onError: "closed" });
    for (let i = 1; i <= 50; i++)
      await limiter({ key: k, max: 1, windowSec: 10, now: T0 + i * 100, onError: "closed" });
    expect(
      (await limiter({ key: k, max: 1, windowSec: 10, now: T0 + 10_001, onError: "closed" })).ok,
    ).toBe(true);
  });

  it("is atomic under concurrency: exactly max of 25 parallel calls pass", async () => {
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        limiter({ key: k, max: 5, windowSec: 60, now: T0, onError: "closed" }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(5);
  });

  it("keeps keys apart (per IP vs per user, different scopes)", async () => {
    const id = newId();
    expect(ipKey("magic-link", "203.0.113.7")).not.toBe(userKey("magic-link", "203.0.113.7"));
    await limiter({
      key: userKey(`t-${id}`, "u-1"),
      max: 1,
      windowSec: 60,
      now: T0,
      onError: "closed",
    });
    expect(
      (
        await limiter({
          key: userKey(`t-${id}`, "u-1"),
          max: 1,
          windowSec: 60,
          now: T0,
          onError: "closed",
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await limiter({
          key: userKey(`t-${id}`, "u-2"),
          max: 1,
          windowSec: 60,
          now: T0,
          onError: "closed",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await limiter({
          key: ipKey(`t-${id}`, "203.0.113.7"),
          max: 1,
          windowSec: 60,
          now: T0,
          onError: "closed",
        })
      ).ok,
    ).toBe(true);
  });

  it("expires its Redis key after the window (no unbounded growth)", async () => {
    const k = key();
    await limiter({ key: k, max: 5, windowSec: 30, now: Date.now(), onError: "closed" });
    const keys = await scanKeys(env().REDIS_URL, `${env().REDIS_KEY_PREFIX}*rl:${k}`);
    expect(keys).toHaveLength(1);
    const ttl = await redis.pttl(keys[0] ?? "");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30_000);
  });

  it("limitOrThrow raises RATE_LIMITED (429) with a user-safe message; tooManyRequests sets Retry-After", async () => {
    const k = key();
    await limitOrThrow({ key: k, max: 1, windowSec: 60, onError: "closed" });
    const err = await limitOrThrow({ key: k, max: 1, windowSec: 60, onError: "closed" }).catch(
      (e: unknown) => e,
    );
    expect(isAppError(err) && err.code === "RATE_LIMITED" && err.status === 429).toBe(true);
    expect((err as Error).message).toMatch(/too many/i);

    const res = tooManyRequests({
      ok: false,
      remaining: 0,
      resetAt: new Date(Date.now() + 42_000),
    });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(41);
    expect(Number(res.headers.get("retry-after"))).toBeLessThanOrEqual(42);
  });

  it("the default limiter uses the shared connection", async () => {
    expect((await limit({ key: key(), max: 1, windowSec: 5, onError: "closed" })).ok).toBe(true);
  });

  it("Redis unreachable: fails open or closed as the caller states (logged either way)", async () => {
    const down = new Redis("redis://127.0.0.1:1", {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const broken = createLimiter(down);
    expect(await broken({ key: key(), max: 1, windowSec: 5, onError: "open" })).toMatchObject({
      ok: true,
      degraded: true,
    });
    expect(await broken({ key: key(), max: 1, windowSec: 5, onError: "closed" })).toMatchObject({
      ok: false,
      degraded: true,
    });
    down.disconnect();
  });
});

describe("[P2-16] the deadline tolerates a stalled event loop (C-302, KI-324)", () => {
  /** Holds the event loop the way a busy server render does: no timer or socket callback runs meanwhile. */
  const stall = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // busy
    }
  };

  it("a reply that arrived while the loop was stalled past 750 ms wins (fail-closed limit admits)", async () => {
    // The rate limiter's real connection, so going back to ioredis's 750 ms command timeout fails this test.
    const conn = createRedis("ratelimit");
    try {
      await conn.ping(); // connected: the eval below is written to the socket at once, not queued
      const pending = createLimiter(conn)({ key: key(), max: 3, windowSec: 60, onError: "closed" });
      stall(1_200);
      const r = await pending;
      expect(r.ok).toBe(true);
      expect(r.degraded).toBeUndefined();
      expect(r.remaining).toBe(2);
    } finally {
      await conn.quit();
    }
  });

  it("a Redis that never answers is refused at about 750 ms (closed), not at the 10 s backstop", async () => {
    // A server that completes ioredis's handshake (HELLO refused → RESP2, then +OK) and goes silent at the EVAL:
    // a hang on a live connection, not a command waiting in the offline queue. (CLIENT PAUSE would stall every
    // test worker on the shared Redis.)
    const sockets: Socket[] = [];
    const server = createServer((s) => {
      sockets.push(s);
      let silent = false;
      s.on("data", (d: Buffer) => {
        for (const cmd of d.toString().split(/(?=^\*\d+\r\n)/m)) {
          if (silent) return;
          const name = /^\*\d+\r\n\$\d+\r\n(\w+)/.exec(cmd)?.[1]?.toLowerCase();
          if (!name) continue;
          if (name === "eval") silent = true;
          else s.write(name === "hello" ? "-ERR unknown command 'hello'\r\n" : "+OK\r\n");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const hung = new Redis({
      host: "127.0.0.1",
      port,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      commandTimeout: 10_000,
      connectTimeout: 2_000,
    });
    try {
      await new Promise<void>((r) =>
        hung.once("ready", () => {
          r();
        }),
      );
      expect(hung.status).toBe("ready");
      const started = Date.now();
      const r = await createLimiter(hung)({ key: key(), max: 3, windowSec: 60, onError: "closed" });
      const took = Date.now() - started;
      expect(r).toMatchObject({ ok: false, degraded: true });
      expect(took).toBeGreaterThanOrEqual(740);
      expect(took).toBeLessThan(2_000);
    } finally {
      hung.disconnect();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
  });
});

describe("[P2-16] IPv6 /48 aggregate bucket (real Redis, FOLLOWUPS 40)", () => {
  const spec = { max: 2, windowSec: 60 };
  /** A fresh /48 per run, so reruns never share buckets (the scope is fresh too). */
  const prefix48 = `2001:db8:${newId().replace(/-/g, "").slice(-4)}`;
  const in64 = (n: number): string => `${prefix48}:${n.toString(16)}::${String(n + 1)}`;

  it("a sprayer rotating /64s inside one /48 is refused by the /48 bucket; one /64 alone is still held by its own", async () => {
    const scope = `t48-${newId()}`;
    const hit = async (ip: string, at: number): Promise<LimitResult> => {
      const opts = ipLimit(scope, ip, spec);
      if (!opts) throw new Error("expected a per-IP limit");
      return limiter({ ...opts, now: at, onError: "closed" });
    };

    // One /64 alone: its own bucket (2) refuses the third hit; the /48 (20) still has room.
    const alone = [
      await hit(in64(0), T0),
      await hit(`${prefix48}:0::ffff`, T0 + 1),
      await hit(in64(0), T0 + 2),
    ];
    expect(alone.map((r) => r.ok)).toEqual([true, true, false]);

    // Nine more /64s fill the /48 (10 × 2 = 20 admitted hits)…
    for (let n = 1; n <= 9; n++) {
      for (let i = 0; i < 2; i++) expect((await hit(in64(n), T0 + 10 * n + i)).ok).toBe(true);
    }
    const aggKey = ipAggregateKey(scope, in64(0));
    if (aggKey === null) throw new Error("expected an aggregate key");
    expect(await redis.zcard(limiterKey(aggKey))).toBe(20);

    // …so the 11th /64, whose own bucket is empty, is refused by the /48, and the refusal is not recorded.
    const eleventh = await hit(in64(10), T0 + 200);
    expect(eleventh).toMatchObject({ ok: false, remaining: 0 });
    expect(eleventh.degraded).toBeUndefined();
    expect(eleventh.resetAt.getTime()).toBe(T0 + 60_000); // the /48's oldest hit expires
    expect(await redis.zcard(limiterKey(ipKey(scope, in64(10))))).toBe(0);
    expect(await redis.zcard(limiterKey(aggKey))).toBe(20);

    // Another /48 and an IPv4 client are untouched.
    expect((await hit("2001:db8:ffff:1::1", T0 + 201)).ok).toBe(true);
    expect((await hit("203.0.113.7", T0 + 202)).ok).toBe(true);

    // Once the window has slid past the first /64's hits, the 11th /64 gets in.
    expect((await hit(in64(10), T0 + 60_002)).ok).toBe(true);
  });
});

describe("[P2-16] load-test IP exemption (step N, F1 + design check 7 Dec)", () => {
  const IP = "81.2.69.160";
  const OTHER = "8.8.4.4";
  const until = T0 + 60 * 60_000;
  const loadEnv = { APP_ENV: "staging", LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: until };
  const exempting = createLimiter(redis, undefined, () => loadEnv);
  const spec = { max: 2, windowSec: 60 };
  /** A fresh scope name would not be exemptible: tests use the real scopes with a unique IP-free suffix key. */
  const hits = async (
    l: Limiter,
    scope: string,
    ip: string,
    n: number,
    at = T0,
    onError: "open" | "closed" = "open",
  ): Promise<LimitResult[]> => {
    const opts = ipLimit(scope, ip, spec);
    if (!opts) throw new Error("expected a per-IP limit");
    const out = [];
    for (let i = 0; i < n; i++) out.push(await l({ ...opts, now: at + i, onError }));
    return out;
  };
  const clear = async (scope: string, ip: string): Promise<void> => {
    await redis.del(limiterKey(ipKey(scope, ip)));
  };

  it("[P2-16] the exact IP is let through on an exemptible scope; the hits still fill the bucket; skips are logged without the IP", async () => {
    await clear("shop-lookup", IP);
    const warn = vi.spyOn(log(), "warn");
    try {
      const r = await hits(exempting, "shop-lookup", IP, 5);
      expect(r.map((x) => x.ok)).toEqual([true, true, true, true, true]);
      expect(r.at(-1)?.remaining).toBe(0);
      expect(await redis.zcard(limiterKey(ipKey("shop-lookup", IP)))).toBe(2);
      flushLoadTestSkips();
      const line = warn.mock.calls.find(
        ([o]) => (o as { event?: string }).event === "load_test.ip_skips",
      );
      expect(line?.[0]).toMatchObject({ counts: { "shop-lookup": 3 } });
      expect(JSON.stringify(line)).not.toContain(IP);
    } finally {
      warn.mockRestore();
      await clear("shop-lookup", IP);
    }
  });

  it("[P2-16] every allowlisted scope is exempt; another IP, a non-allowlisted scope and a per-user key are still refused", async () => {
    for (const scope of ["shop-lookup", "offers-pages", "sse", "member-qr"]) {
      await clear(scope, IP);
      expect(
        (await hits(exempting, scope, IP, 3)).map((x) => x.ok),
        scope,
      ).toEqual([true, true, true]);
      await clear(scope, IP);
    }
    await clear("shop-lookup", OTHER);
    expect((await hits(exempting, "shop-lookup", OTHER, 3)).map((x) => x.ok)).toEqual([
      true,
      true,
      false,
    ]);
    await clear("shop-lookup", OTHER);
    for (const scope of ["auth", "magic-link", "staff-login", "registration", "member-qr-x"]) {
      await clear(scope, IP);
      expect(
        (await hits(exempting, scope, IP, 3)).map((x) => x.ok),
        scope,
      ).toEqual([true, true, false]);
      await clear(scope, IP);
    }
    const userBucket = userKey("member-qr", newId());
    const perUser = [];
    for (let i = 0; i < 3; i++)
      perUser.push(await exempting({ key: userBucket, ...spec, now: T0 + i, onError: "open" }));
    expect(perUser.map((x) => x.ok)).toEqual([true, true, false]);
  });

  it("[P2-16] a hand-built loadTest marker on another key does nothing", async () => {
    const k = key();
    const out = [];
    for (let i = 0; i < 3; i++)
      out.push(
        await exempting({
          key: k,
          ...spec,
          now: T0 + i,
          onError: "open",
          loadTest: { scope: "shop-lookup", ip: IP },
        }),
      );
    expect(out.map((x) => x.ok)).toEqual([true, true, false]);
  });

  it("[P2-16] after UNTIL the same process refuses again (no restart); off staging it never applies", async () => {
    await clear("sse", IP);
    const late = await hits(exempting, "sse", IP, 3, until);
    expect(late.map((x) => x.ok)).toEqual([true, true, false]);
    await clear("sse", IP);
    for (const APP_ENV of ["production", "test", "local"]) {
      const l = createLimiter(redis, undefined, () => ({ ...loadEnv, APP_ENV }));
      expect(
        (await hits(l, "sse", IP, 3)).map((x) => x.ok),
        APP_ENV,
      ).toEqual([true, true, false]);
      await clear("sse", IP);
    }
  });

  it("[P2-16] Redis down: the caller's fail mode stands for the exempt IP too (degraded verdicts are never skipped)", async () => {
    const down = new Redis("redis://127.0.0.1:1", {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    const broken = createLimiter(down, undefined, () => loadEnv);
    const [closed] = await hits(broken, "member-qr", IP, 1, T0, "closed");
    expect(closed).toMatchObject({ ok: false, degraded: true });
    down.disconnect();
  });

  it("[P2-16] spoofed headers never reach the exemption: only clientIp()'s trusted source counts", async () => {
    // LANDING_LIMIT is 60 a minute: 61 lookups say whether the 61st was refused.
    const lastOf61 = async (headers: Record<string, string>, trusted: "caddy" | "cloudflare") => {
      let last: boolean | undefined;
      for (let i = 0; i < 61; i++)
        last = (
          await checkLandingLimit(new Headers(headers), {
            trusted,
            limiter: exempting,
            now: T0 + i,
          })
        )?.ok;
      return last;
    };
    const spoofs: Array<[Record<string, string>, "caddy" | "cloudflare", string]> = [
      // Behind Caddy, CF-Connecting-IP is client-controlled: the right-most XFF entry is the address.
      [{ "cf-connecting-ip": IP, "x-forwarded-for": OTHER }, "caddy", OTHER],
      [{ "x-forwarded-for": `${IP}, ${OTHER}` }, "caddy", OTHER],
      // Behind Cloudflare, X-Forwarded-For is ignored.
      [{ "x-forwarded-for": IP, "cf-connecting-ip": OTHER }, "cloudflare", OTHER],
      // A list in CF-Connecting-IP is no address: the strict shared "unknown" bucket.
      [{ "cf-connecting-ip": `${IP}, ${OTHER}` }, "cloudflare", "unknown"],
    ];
    for (const [headers, trusted, seen] of spoofs) {
      await clear("shop-lookup", seen);
      expect(await lastOf61(headers, trusted), JSON.stringify(headers)).toBe(false);
      await clear("shop-lookup", seen);
    }
    // The real header under the right proxy is exempt.
    await clear("shop-lookup", IP);
    expect(await lastOf61({ "cf-connecting-ip": IP }, "cloudflare")).toBe(true);
    await clear("shop-lookup", IP);
  });
});
