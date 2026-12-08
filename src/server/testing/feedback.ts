import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import { alertsShop, feedbackAlertKey } from "@/lib/low-rating";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, notifications, outbox, shopStaff } from "@/server/db/schema";
import { notificationIdFor } from "@/server/notifications/notify";
import { deliverRealtime } from "@/server/realtime/publish";
import { earlierLowRatingsToday } from "@/server/repos/feedback";

/**
 * What the worker's `feedback-received` jobs do for one shop (E2E has no worker, and the web process no system pool,
 * so it can't call `alertLowRating`): the job's own rule, daily cap count and dedupe key (P3-14), on the owner
 * connection. The job itself: tests/integration/feedback-alert.test.ts.
 */
export async function runFeedbackJobs(shopId: string): Promise<number> {
  const jobs = await db()
    .select({
      id: outbox.id,
      feedbackId: feedback.id,
      stars: feedback.stars,
      at: feedback.createdAt,
      earlierLowToday: earlierLowRatingsToday,
    })
    .from(outbox)
    .innerJoin(feedback, sql`${feedback.id}::text = ${outbox.payload}->'data'->>'feedbackId'`)
    .where(
      and(
        eq(outbox.jobName, "feedback-received"),
        eq(feedback.shopId, shopId),
        isNull(outbox.dispatchedAt),
      ),
    );
  if (jobs.length === 0) return 0;
  const team = await db()
    .select({ userId: shopStaff.userId })
    .from(shopStaff)
    .where(and(eq(shopStaff.shopId, shopId), eq(shopStaff.active, true)));
  const rows = jobs.filter(alertsShop).flatMap((j) =>
    team.map(({ userId }) => ({
      id: notificationIdFor(feedbackAlertKey(j.feedbackId), userId),
      userId,
      shopId,
      type: "feedback_alert",
      category: "transactional" as const,
      payload: { shopId, feedbackId: j.feedbackId },
      createdAt: j.at,
    })),
  );
  if (rows.length > 0) await db().insert(notifications).values(rows).onConflictDoNothing();
  await db()
    .update(outbox)
    .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
    .where(
      inArray(
        outbox.id,
        jobs.map((j) => j.id),
      ),
    );
  if (rows.length > 0)
    await deliverRealtime({
      targets: [{ kind: "shop", id: shopId }],
      event: { type: "notification", data: {} },
    });
  return jobs.length;
}

/** `count` pieces of one member's private feedback, a minute apart, the newest now. Their ids, newest first. */
export async function seedFeedback(
  membershipId: string,
  shopId: string,
  { count, ...row }: { count: number; stars: number; note?: string | undefined },
): Promise<string[]> {
  const rows = Array.from({ length: count }, (_, i) => ({
    ...row,
    id: newId(),
    shopId,
    membershipId,
    idempotencyKey: newId(),
    createdAt: new Date(Date.now() - i * 60_000),
  }));
  await db().insert(feedback).values(rows);
  return rows.map((r) => r.id);
}
