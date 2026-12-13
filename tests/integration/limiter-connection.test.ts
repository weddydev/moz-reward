import { readdirSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { AttemptGuardUnavailable, reserveAttempt } from "@/server/auth/attempt-guard";
import {
  COMMAND_BACKSTOP_MS,
  createRedis,
  DeadlineRedis,
  LIMITER_DEADLINE_MS,
} from "@/server/jobs/connection";
import { limiterRedis } from "@/server/security/rate-limit";
import { reserveRedeemAttempt } from "@/server/security/redeem-guard";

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
