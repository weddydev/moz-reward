import { readdirSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { AttemptGuardUnavailable, reserveAttempt } from "@/server/auth/attempt-guard";
import { consumeStepUp, hasStepUp, storeStepUpGrant } from "@/server/auth/step-up";
import { env } from "@/server/env";
import {
  COMMAND_BACKSTOP_MS,
  createRedis,
  DeadlineRedis,
  LIMITER_DEADLINE_MS,
  REQUEST_PATH_SOCKET_TIMEOUT_MS,
} from "@/server/jobs/connection";
import { limiterRedis } from "@/server/security/rate-limit";
import {
  RedeemGuardUnavailable,
  reserveRedeemAttempt,
  toldKey,
} from "@/server/security/redeem-guard";
import { claimFileRetry } from "@/server/services/file-jobs";
import { takeDailyDraft } from "@/server/services/review-help-limit";

/**
 * KI-324 for the `limiter` connection (guards, grants, markers: attempt-guard, step-up, redeem-guard, the download
 * markers…). ioredis's own `commandTimeout` fires in the timers phase, before the poll phase reads a reply that came
 * in while the event loop was stalled, so a healthy Redis lost and fail-closed guards refused. The connection's own
 * deadline defers its verdict one loop turn; a Redis that has not answered still errors at ~750 ms.
 */
describe("[P4-10] the limiter connection's deadline tolerates a stalled event loop (KI-324)", () => {
  /** Holds the event loop the way a busy server render does: no timer or socket callback runs meanwhile. */
  const stall = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // busy
    }
  };

  it("a reply that arrived while the loop was stalled past 750 ms wins", async () => {
    // The real `limiter` connection, so going back to ioredis's 750 ms command timeout fails this test.
    const conn = createRedis("limiter");
    try {
      await conn.ping(); // connected: the commands below are written to the socket at once, not queued
      const k = `test:limiter:${newId()}`;
      const pending = Promise.all([conn.incr(k), conn.pexpire(k, 60_000)]);
      stall(1_200);
      expect(await pending).toEqual([1, 1]);
      // A pipeline (MULTI is how the guards count and expire together) takes the same path.
      const multi = conn.multi().incr(k).pttl(k).exec();
      stall(1_200);
      const replies = await multi;
      expect(replies?.[0]).toEqual([null, 2]);
    } finally {
      await conn.quit();
    }
  });

  it("fail-closed guards on the shared limiter connection decide normally after a 1.2 s stall (attempt guard, redeem guard)", async () => {
    await limiterRedis().ping();
    const spec = { lockAfter: 5, baseLockSec: 60, maxLockSec: 15 * 60, memorySec: 60 * 60 };
    const attempt = reserveAttempt({ account: `test:acct:${newId()}`, spec, mode: "lock" });
    stall(1_200);
    expect((await attempt).kind).toBe("reserved");
    const redeem = reserveRedeemAttempt({ shopId: newId(), staffId: newId(), liveCodes: 1 });
    stall(1_200);
    expect((await redeem).kind).toBe("reserved");
  });

  it("a redeem reserve that lands after its refusal is taken back out of the shop's and the team member's budget", async () => {
    const slow = new DeadlineRedis(env().REDIS_URL, {}, 100);
    try {
      await slow.ping();
      const [shopId, staffId] = [newId(), newId()];
      // Redis answers this connection's next commands only after the 0.5 s wait, so after their deadline.
      slow.blpop(`test:limiter:${newId()}`, 0.5).catch(() => undefined);
      await expect(
        reserveRedeemAttempt({ shopId, staffId, liveCodes: 1, redis: slow }),
      ).rejects.toBeInstanceOf(RedeemGuardUnavailable);
      await new Promise((r) => setTimeout(r, 800));
      await slow.ping(); // everything sent before it has run
      const shopKey = toldKey(shopId).replace(/told$/, "spent");
      const staffKey = shopKey.replace(`shop:${shopId}`, `staff:${shopId}:${staffId}`);
      expect(await limiterRedis().zcard(shopKey)).toBe(0);
      expect(await limiterRedis().zcard(staffKey)).toBe(0);
    } finally {
      slow.disconnect();
    }
  });

  it("a late reserve that used the shop's first refusal gives it back, and never another attempt's", async () => {
    const slow = new DeadlineRedis(env().REDIS_URL, {}, 100);
    const late = async (shopId: string): Promise<void> => {
      slow.blpop(`test:limiter:${newId()}`, 0.5).catch(() => undefined);
      await expect(
        reserveRedeemAttempt({ shopId, staffId: newId(), liveCodes: 100, redis: slow }),
      ).rejects.toBeInstanceOf(RedeemGuardUnavailable);
      await new Promise((r) => setTimeout(r, 800));
      await slow.ping();
    };
    try {
      await slow.ping();
      const shopId = newId();
      // 6 × 101 of the shop's 700: the next one is refused.
      for (let i = 0; i < 6; i++)
        expect(
          (await reserveRedeemAttempt({ shopId, staffId: newId(), liveCodes: 100 })).kind,
        ).toBe("reserved");
      await late(shopId);
      expect(await limiterRedis().exists(toldKey(shopId))).toBe(0);
      const refuse = () => reserveRedeemAttempt({ shopId, staffId: newId(), liveCodes: 100 });
      expect(await refuse()).toMatchObject({ kind: "shop_exhausted", firstRefusal: true });
      await late(shopId);
      expect(await refuse()).toMatchObject({ kind: "shop_exhausted", firstRefusal: false });
    } finally {
      slow.disconnect();
    }
  });

  it("the limiter connection's values are set explicitly: a DeadlineRedis, 750 ms deadline, 10 s backstop (SECURITY §14)", async () => {
    const conn = limiterRedis();
    expect(conn).toBeInstanceOf(DeadlineRedis);
    expect(LIMITER_DEADLINE_MS).toBe(750);
    expect((conn as DeadlineRedis).deadlineMs).toBe(LIMITER_DEADLINE_MS);
    expect(COMMAND_BACKSTOP_MS).toBe(10_000);
    expect(conn.options.commandTimeout).toBe(COMMAND_BACKSTOP_MS);
    const ratelimit = createRedis("ratelimit");
    expect(ratelimit).not.toBeInstanceOf(DeadlineRedis); // keeps withDeadline (its late-write ZREM needs the reply)
    ratelimit.disconnect();
    await Promise.resolve();
  });

  it("nothing calls duplicate() in app code: ioredis's copy is a plain Redis without the deadline", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
    );
    expect(files.length).toBeGreaterThan(100); // the listing really read the app code
    const callers = files.filter((f) =>
      /\bduplicate\b\s*\(/.test(readFileSync(path.join("src", f), "utf8")),
    );
    expect(callers).toEqual([]);
  });

  it("a Redis that never answers is refused at about 750 ms (fail closed stays closed), not at the 10 s backstop", async () => {
    // A server that completes ioredis's handshake (HELLO refused → RESP2, then +OK) and goes silent at the INCR:
    // a hang on a live connection, as the rate-limit test does for `ratelimit`.
    const sockets: Socket[] = [];
    const server = createServer((s) => {
      sockets.push(s);
      let silent = false;
      s.on("data", (d: Buffer) => {
        for (const cmd of d.toString().split(/(?=^\*\d+\r\n)/m)) {
          if (silent) return;
          const name = /^\*\d+\r\n\$\d+\r\n(\w+)/.exec(cmd)?.[1]?.toLowerCase();
          if (!name) continue;
          if (name === "incr") silent = true;
          else s.write(name === "hello" ? "-ERR unknown command 'hello'\r\n" : "+OK\r\n");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const hung = new DeadlineRedis(`redis://127.0.0.1:${String(port)}`, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectTimeout: 2_000,
    });
    try {
      await new Promise<void>((r) =>
        hung.once("ready", () => {
          r();
        }),
      );
      const started = Date.now();
      await expect(hung.incr(`test:limiter:${newId()}`)).rejects.toThrow("Command timed out");
      const took = Date.now() - started;
      expect(took).toBeGreaterThanOrEqual(LIMITER_DEADLINE_MS - 10);
      expect(took).toBeLessThan(1_500); // the 10 s backstop must never be what refuses
      // A fail-closed guard on this connection gives its "unavailable" answer just as fast.
      const spec = { lockAfter: 5, baseLockSec: 60, maxLockSec: 15 * 60, memorySec: 60 * 60 };
      const guardStarted = Date.now();
      await expect(
        reserveAttempt({ account: `test:acct:${newId()}`, spec, mode: "lock", redis: hung }),
      ).rejects.toBeInstanceOf(AttemptGuardUnavailable);
      expect(Date.now() - guardStarted).toBeLessThan(1_500);
    } finally {
      hung.disconnect();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
  });
});

/**
 * P5-07 (FOLLOWUPS `[P5-07]` MEDIUM, KI-324 class): each request-path caller on the `limiter` connection named in the
 * criterion decides normally after a stalled loop (the connection's deadline, P4-10 B) and still fails closed when
 * Redis errors: step-up grants (`auth/step-up.ts`), the review-help day count (`review-help-limit.ts`) and the
 * download guards (`file-jobs.ts` Try again claim). attempt-guard and redeem-guard are covered above.
 */
describe("[P5-07] every limiter caller: stalled loop → normal answer; Redis error → fail closed", () => {
  const stall = (ms: number): void => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // busy
    }
  };
  const customer = (userId: string) =>
    ({ kind: "customer", userId }) as unknown as Parameters<typeof claimFileRetry>[0];
  const grant = () => ({
    sessionId: newId(),
    userId: newId(),
    shopId: newId(),
    purpose: "customer-export" as const,
  });
  const timedOut = () => Promise.reject(new Error("Command timed out"));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("step-up: a grant is stored and used once after 1.2 s stalls", async () => {
    await limiterRedis().ping();
    const target = grant();
    const stored = storeStepUpGrant(target);
    stall(1_200);
    await stored;
    const used = consumeStepUp(target);
    stall(1_200);
    expect(await used).toBe(true);
    expect(await consumeStepUp(target)).toBe(false); // single use
  });

  it("review help: the day count is taken after a 1.2 s stall", async () => {
    await limiterRedis().ping();
    const take = takeDailyDraft(newId(), 5);
    stall(1_200);
    await expect(take).resolves.toBeUndefined();
  });

  it("download guard: the Try again claim is won by exactly one press after a 1.2 s stall", async () => {
    await limiterRedis().ping();
    const scope = customer(newId());
    const ref = newId();
    const first = claimFileRetry(scope, "pdf/receipt", ref);
    stall(1_200);
    expect(await first).toBe(true);
    expect(await claimFileRetry(scope, "pdf/receipt", ref)).toBe(false);
  });

  it("a Redis error is never read as a yes: each caller refuses with UNAVAILABLE", async () => {
    const conn = limiterRedis();
    vi.spyOn(conn, "set").mockImplementation(timedOut);
    vi.spyOn(conn, "getdel").mockImplementation(timedOut);
    vi.spyOn(conn, "exists").mockImplementation(timedOut);
    vi.spyOn(conn, "eval").mockImplementation(timedOut);
    await expect(storeStepUpGrant(grant())).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(consumeStepUp(grant())).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(hasStepUp(grant())).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(takeDailyDraft(newId(), 5)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(claimFileRetry(customer(newId()), "pdf/receipt", newId())).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
  });
});

describe("[P5-07] request-path connections set ioredis's socketTimeout explicitly (SECURITY §14, FOLLOWUPS L383)", () => {
  it("limiter, ratelimit and cache: 5 s; the blocking worker and the subscriber: none", async () => {
    expect(REQUEST_PATH_SOCKET_TIMEOUT_MS).toBe(5_000);
    for (const role of ["limiter", "ratelimit", "cache"] as const) {
      const conn = createRedis(role);
      expect(conn.options.socketTimeout, role).toBe(REQUEST_PATH_SOCKET_TIMEOUT_MS);
      conn.disconnect();
    }
    for (const role of ["worker", "subscriber"] as const) {
      const conn = createRedis(role);
      expect(conn.options.socketTimeout, role).toBeUndefined();
      conn.disconnect();
    }
    await Promise.resolve();
  });

  it("a Redis that goes silent has its socket closed, so timed-out commands don't pile up in the reply queue", async () => {
    const sockets: Socket[] = [];
    const server = createServer((s) => {
      sockets.push(s);
      let silent = false;
      s.on("data", (d: Buffer) => {
        for (const cmd of d.toString().split(/(?=^\*\d+\r\n)/m)) {
          if (silent) return;
          const name = /^\*\d+\r\n\$\d+\r\n(\w+)/.exec(cmd)?.[1]?.toLowerCase();
          if (!name) continue;
          if (name === "incr") silent = true;
          else s.write(name === "hello" ? "-ERR unknown command 'hello'\r\n" : "+OK\r\n");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    // Same options as the real limiter, with a short socket timeout so the test is quick.
    const hung = new DeadlineRedis(`redis://127.0.0.1:${String(port)}`, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectTimeout: 2_000,
      socketTimeout: 300,
      retryStrategy: () => null,
    });
    try {
      await new Promise<void>((r) =>
        hung.once("ready", () => {
          r();
        }),
      );
      const closed = new Promise<number>((r) =>
        hung.once("close", () => {
          r(Date.now());
        }),
      );
      const started = Date.now();
      await expect(hung.incr(`test:limiter:${newId()}`)).rejects.toThrow();
      expect((await closed) - started).toBeLessThan(1_500);
    } finally {
      hung.disconnect();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
  });
});
