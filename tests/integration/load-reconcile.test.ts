import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { testOwnerDb as db } from "@/server/db/client";
import { integrityIssues, notifications, outbox } from "@/server/db/schema";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { compareSnapshots } from "../../scripts/lib/load-reconcile";
import { readSnapshot } from "../../scripts/lib/load-reconcile-db";
import { makeShop, makeUser } from "../fixtures/factories";

/** An outbox row dispatched `minutesAgo`, as the relay leaves it. */
async function dispatched(minutesAgo: number, over: Partial<typeof outbox.$inferInsert> = {}) {
  const id = newId();
  const at = new Date(Date.now() - minutesAgo * 60_000);
  await db()
    .insert(outbox)
    .values({
      id,
      queue: "notifications",
      jobName: "push-system",
      payload: { v: 1, data: { id } },
      createdAt: at,
      dispatchedAt: at,
      ...over,
    });
  return id;
}

const count = async (): Promise<number> => {
  const [row] = [
    ...(await db().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`)),
  ];
  return row?.n ?? 0;
};

afterAll(async () => {
  await closeQueues();
});

describe("[P5-11] load-reconcile readings", () => {
  it("[P5-11] a run whose jobs all finished passes, and reading changes nothing", async () => {
    const id = await dispatched(5);
    await getQueue("notifications").add("push-system", {}, { jobId: id, delay: 3_600_000 });
    const before = await readSnapshot(null);
    expect(before.outbox.open).toBeGreaterThanOrEqual(1);
    expect(before.missingJobs).toEqual([]);

    await db().execute(sql`UPDATE outbox SET completed_at = now() WHERE id = ${id}::uuid`);
    const rows = await count();
    const after = await readSnapshot(before.takenAt);
    expect(after.sinceStart?.earlierStillOpenOrFinishedSince).toBe(before.outbox.open);
    expect(compareSnapshots(before, after).mismatches).toEqual([]);
    expect(await count()).toBe(rows);
    expect(await db().select().from(integrityIssues)).toEqual([]);
  });

  it("[P5-11] finds a job gone from Redis, a row that vanished and a job given up on", async () => {
    const lost = await dispatched(5);
    const parked = await dispatched(5, { deferredUntil: new Date(Date.now() + 3_600_000) });
    const before = await readSnapshot(null);
    // Parked on purpose is not missing; a dispatched row with no job is.
    expect(before.missingJobs.map((j) => j.id)).toContain(lost);
    expect(before.missingJobs.map((j) => j.id)).not.toContain(parked);

    await db().execute(sql`DELETE FROM outbox WHERE id = ${parked}::uuid`);
    await db().execute(sql`UPDATE outbox SET failed_at = now() WHERE id = ${lost}::uuid`);
    const after = await readSnapshot(before.takenAt);
    expect(compareSnapshots(before, after).mismatches).toEqual([
      "1 outbox row(s) open before the run are gone",
      "1 job(s) given up on since",
    ]);
  });

  it("[P5-11] finds the same notice and the same push job written twice since the first reading", async () => {
    const [user, shop] = await Promise.all([makeUser(), makeShop({ status: "active" })]);
    const before = await readSnapshot(null);
    const notice = {
      userId: user.id,
      shopId: shop.id,
      type: "announcement",
      category: "marketing" as const,
      payload: { shopId: shop.id, announcementId: newId() },
    };
    await db()
      .insert(notifications)
      .values([
        { ...notice, id: newId() },
        { ...notice, id: newId() },
        { ...notice, id: newId(), payload: { ...notice.payload, announcementId: newId() } },
      ]);
    const payload = { v: 1, data: { notificationIds: [newId()] } };
    const row = { queue: "notifications", jobName: "push-system", payload };
    await db()
      .insert(outbox)
      .values([
        { ...row, id: newId() },
        { ...row, id: newId() },
      ]);
    const after = await readSnapshot(before.takenAt);
    expect(after.sinceStart).toMatchObject({ created: 2, duplicateNotices: 1, duplicateSends: 1 });
  });
});
