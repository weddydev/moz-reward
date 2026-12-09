import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { LOAD_FANOUT_MAX, removeLoadSeed } from "@/server/db/load-seed";
import { outbox } from "@/server/db/schema";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { startRelay } from "@/server/jobs/relay";
import { startWorkers } from "@/server/jobs/worker";
import { loadSeedMain } from "../../scripts/lib/load-seed-main";

/**
 * P3-14 criterion 4, local rehearsal: `seed --fanout N` and `fanout` through the CLI's entry point, the fan-out on the
 * real relay and `notifications` worker against the local stack, at FANOUT_N members (default 2,000; up to 10,000).
 * Proves the timer end to end before the staging run; the staging run itself is the evidence. Opt-in: `pnpm test:scale`.
 */
const N = Number(process.env.FANOUT_N ?? 2_000);
const STAGING = { appEnv: "staging", flag: "1" } as const;

afterAll(async () => {
  await removeLoadSeed(dbAs("system"));
  await closeQueues();
});

describe("[P3-14] fan-out rehearsal (criterion 4)", () => {
  it(
    `[P3-14] one announcement to ${String(N)} seeded members: PASS inside 10 min, 0 email rows`,
    { timeout: 20 * 60_000 },
    async () => {
      expect(Number.isSafeInteger(N) && N >= 1 && N <= LOAD_FANOUT_MAX).toBe(true);
      await db().delete(outbox);
      await getQueue("notifications").obliterate({ force: true });
      const lines: string[] = [];
      const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
      const t0 = Date.now();
      expect(await loadSeedMain(["seed", "--fanout", String(N)], STAGING, io, async () => {})).toBe(
        0,
      );
      const seedMs = Date.now() - t0;
      const relay = startRelay();
      const workers = startWorkers(["notifications"]);
      try {
        const rc = await loadSeedMain(["fanout"], STAGING, io, async () => {}, undefined, {
          pollMs: 1_000,
        });
        console.warn(`[P3-14] fan-out rehearsal: seed ${String(seedMs)} ms\n${lines.join("\n")}`);
        expect(rc).toBe(0);
      } finally {
        await relay.stop();
        await workers.close();
      }
      const t1 = Date.now();
      const { left } = await removeLoadSeed(dbAs("system"));
      console.warn(`[P3-14] fan-out rehearsal: remove ${String(Date.now() - t1)} ms`);
      expect(Object.values(left).every((n) => n === 0)).toBe(true);
      const [email] = [
        ...((await db().execute(
          sql`SELECT count(*)::int AS n FROM outbox WHERE queue = 'email'`,
        )) as unknown as Iterable<{ n: number }>),
      ];
      expect(email?.n).toBe(0);
    },
  );
});
