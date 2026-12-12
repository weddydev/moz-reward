import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { windowEntityId } from "@/lib/fraud/entity";
import { FRAUD_LIMITS, FRAUD_RULES } from "@/lib/fraud/rules";
import { testOwnerDb as db } from "@/server/db/client";
import { fraudAwardEvents, fraudFlags, outbox, pointRequests, receipts } from "@/server/db/schema";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { QUEUE_NAMES } from "@/server/jobs/registry";
import { relayOnce } from "@/server/jobs/relay";
import { registryProcessor } from "@/server/jobs/worker";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import { LATENCY_PROBE_ITEM } from "../../scripts/lib/fraud-latency";
import { makeProbeAwards } from "../../scripts/lib/fraud-latency-awards";
import { clearOfUkMidnight } from "../support/uk-clock";
import type { Job } from "bullmq";

/**
 * [P4-08] latency (plan §7 "Latency"): award → flag through the real path, not a direct `checkAward` call. Real
 * approvals write their `fraud:award-check` outbox rows; one relay pass moves them to the `fraud` queue in Redis; the
 * worker's own processor (`registryProcessor("fraud")`, the one `startWorkers` hands BullMQ) runs each queued job
 * once, in queue order, under the scope read back from its outbox row. The 6th award by one team member to one
 * customer in an ISO week trips rule 3; its flag must exist with `alerted_at` stamped (the `fraud.flag` alert went
 * out through the shared alerter) well inside the 60 s target. No timers: every step is awaited, so it is
 * deterministic; the bound is measured from the triggering award, on the wall clock and on the database's clock.
 */

const TARGET_MS = 60_000;

beforeAll(async () => {
  await clearOfUkMidnight();
  // Only this file's rows are relayed and only its jobs are in the queue (per-worker database and Redis prefix).
  await db().delete(outbox);
  await getQueue("fraud").obliterate({ force: true });
}, 3 * 60_000);

afterAll(async () => {
  // The relay also moved the approvals' other rows (notifications, realtime) and the alert went to `email`.
  await Promise.all(QUEUE_NAMES.map((q) => getQueue(q).obliterate({ force: true })));
  await closeQueues();
});

/** Runs every job waiting in the fraud queue once through the worker's processor; returns how many ran. */
async function runFraudWorkerOnce(): Promise<number> {
  const queue = getQueue("fraud");
  const jobs = (await queue.getJobs(["waiting", "prioritized"], 0, -1, true)) as Job[];
  const processor = registryProcessor("fraud");
  for (const job of jobs) {
    await processor(job, "test-token");
    // BullMQ would move it to `completed`; taking it off the list keeps the next pass to new jobs only.
    await job.remove();
  }
  return jobs.length;
}

describe("[P4-08] fraud latency: award → outbox relay → worker → flag", () => {
  it("[P4-08] the 6th weekly award by one team member trips rule 3; the flag and its alert land within 60 s of that award", async () => {
    const [shop, ownerUser, customerUser] = await Promise.all([
      makeShop({ status: "active" }),
      makeUser(),
      makeUser(),
    ]);
    await Promise.all([makeStaff(shop.id, ownerUser.id, "owner"), makeProgramme(shop.id, 1_000)]);
    const member = await makeMembership(customerUser.id, shop.id);

    // Five awards: counted by the worker, no flag yet (the bound is "more than 5").
    for (let i = 0; i < FRAUD_LIMITS.staffCustomerWeekly; i++) await approvedVisit(member);
    expect((await relayOnce()).dispatched).toBeGreaterThanOrEqual(FRAUD_LIMITS.staffCustomerWeekly);
    expect(await runFraudWorkerOnce()).toBe(FRAUD_LIMITS.staffCustomerWeekly);
    const quiet = await db().select().from(fraudFlags).where(eq(fraudFlags.shopId, shop.id));
    expect(quiet).toEqual([]);

    // The triggering award, then one relay pass and one worker pass.
    const started = performance.now();
    const trigger = await approvedVisit(member);
    const relayed = await relayOnce();
    expect(relayed.failed).toBe(0);
    expect(await runFraudWorkerOnce()).toBe(1);
    const wallMs = performance.now() - started;

    const [receipt] = await db()
      .select({ createdAt: receipts.createdAt })
      .from(receipts)
      .where(eq(receipts.id, trigger.receiptId));
    if (!receipt) throw new Error("no receipt for the triggering award");
    const flags = await db()
      .select()
      .from(fraudFlags)
      .where(
        and(eq(fraudFlags.shopId, shop.id), eq(fraudFlags.rule, FRAUD_RULES.staffCustomerWeekly)),
      );
    expect(flags).toHaveLength(1);
    const [flag] = flags;
    if (!flag) throw new Error("no rule 3 flag");
    expect(flag).toMatchObject({
      entity: "staff_customer_week",
      severity: "medium",
      status: "open",
      subjectUserId: customerUser.id,
      staffUserId: ownerUser.id,
    });
    expect(flag.entityId).toBe(
      windowEntityId("staff_customer_week", [
        ownerUser.id,
        customerUser.id,
        shop.id,
        String(flag.details.weekStart),
      ]),
    );
    // C-101: the alert went out and was stamped (a medium flag alerts too; only `urgent` differs).
    expect(flag.alertedAt).not.toBeNull();
    const alertedAt = flag.alertedAt as Date;

    // Award → flag and award → alert on the database clock; the whole hop on the wall clock.
    const toFlag = flag.createdAt.getTime() - receipt.createdAt.getTime();
    const toAlert = alertedAt.getTime() - receipt.createdAt.getTime();
    expect(toFlag).toBeGreaterThanOrEqual(0);
    expect(toAlert).toBeGreaterThanOrEqual(toFlag);
    expect(toAlert).toBeLessThan(TARGET_MS);
    expect(wallMs).toBeLessThan(TARGET_MS);
    // Every relayed fraud row is completed (the worker recorded it; a replay would skip it).
    const rows = await db()
      .select({ completedAt: outbox.completedAt })
      .from(outbox)
      .where(and(eq(outbox.queue, "fraud"), eq(outbox.jobName, "award-check")));
    expect(rows).toHaveLength(FRAUD_LIMITS.staffCustomerWeekly + 1);
    expect(rows.every((r) => r.completedAt !== null)).toBe(true);
  });
});

describe("[P4-08] pnpm fraud:latency --make-awards: probe awards through the request and approval services", () => {
  it("[P4-08] each customer asks, the staff member approves; receipts carry the probe line; a waiting request is left alone; the worker checks every probe", async () => {
    const [shop, ownerUser, staffUser, a, b, waiting] = await Promise.all([
      makeShop({ status: "active" }),
      makeUser(),
      makeUser(),
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    await Promise.all([
      makeStaff(shop.id, ownerUser.id, "owner"),
      makeStaff(shop.id, staffUser.id, "staff"),
      makeProgramme(shop.id, 1_000),
    ]);
    const [, , w] = await Promise.all([
      makeMembership(a.id, shop.id),
      makeMembership(b.id, shop.id),
      makeMembership(waiting.id, shop.id),
    ]);
    // The demo's own open request: the probe must not approve it.
    const [open] = await db()
      .insert(pointRequests)
      .values({
        membershipId: w.id,
        userId: waiting.id,
        shopId: shop.id,
        idempotencyKey: crypto.randomUUID(),
      })
      .returning({ id: pointRequests.id });

    const outcome = await makeProbeAwards({
      shopId: shop.id,
      approverId: staffUser.id,
      ownerId: ownerUser.id,
      customerIds: [a.id, waiting.id, b.id],
      n: 4,
    });
    expect(outcome.skipped).toEqual([{ customerId: waiting.id, why: "request open" }]);
    expect(outcome.made.map((m) => m.customerId).sort()).toEqual([a.id, a.id, b.id].sort());
    const [still] = await db()
      .select({ status: pointRequests.status })
      .from(pointRequests)
      .where(eq(pointRequests.id, open?.id ?? ""));
    expect(still?.status).toBe("pending");

    const ids = outcome.made.map((m) => m.receiptId);
    const made = await db()
      .select({ id: receipts.id, data: receipts.data, shopId: receipts.shopId })
      .from(receipts)
      .where(inArray(receipts.id, ids));
    expect(made).toHaveLength(3);
    for (const r of made) {
      expect(r.shopId).toBe(shop.id);
      expect(r.data.items).toEqual([LATENCY_PROBE_ITEM]);
    }

    // The probe's awards reach the worker like any other: one relay pass, one worker pass, every one checked.
    await relayOnce();
    await runFraudWorkerOnce();
    const checked = await db()
      .select({ receiptId: fraudAwardEvents.receiptId })
      .from(fraudAwardEvents)
      .where(inArray(fraudAwardEvents.receiptId, ids));
    expect(checked).toHaveLength(3);
  });

  it("[P4-08] an award the probe can't approve (routed to the owner) is declined before it throws: nothing left in the queue", async () => {
    const [shop, ownerUser, staffUser, a] = await Promise.all([
      makeShop({ status: "active" }),
      makeUser(),
      makeUser(),
      makeUser(),
    ]);
    await Promise.all([
      makeStaff(shop.id, ownerUser.id, "owner"),
      // Any probe award is above this member's per-award limit, so it goes to the owner.
      makeStaff(shop.id, staffUser.id, "staff", { perAwardLimit: 1 }),
      makeProgramme(shop.id, 1_000),
    ]);
    await makeMembership(a.id, shop.id);
    await expect(
      makeProbeAwards({
        shopId: shop.id,
        approverId: staffUser.id,
        ownerId: ownerUser.id,
        customerIds: [a.id],
        n: 1,
      }),
    ).rejects.toThrow(/awaiting_owner/);
    const rows = await db()
      .select({ status: pointRequests.status, rejectReason: pointRequests.rejectReason })
      .from(pointRequests)
      .where(eq(pointRequests.userId, a.id));
    expect(rows).toEqual([{ status: "rejected", rejectReason: "other" }]);
  });
});
