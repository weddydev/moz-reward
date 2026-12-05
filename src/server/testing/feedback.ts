import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { isLowRating } from "@/lib/low-rating";
import { testOwnerDb as db } from "@/server/db/client";
import { feedback, notifications, outbox, shopStaff } from "@/server/db/schema";
import { notificationIdFor } from "@/server/notifications/notify";
import { deliverRealtime } from "@/server/realtime/publish";

/**
 * What the worker's `feedback-received` jobs do for one shop (E2E has no worker, and the web process no system pool).
 * The job itself: tests/integration/feedback-alert.test.ts.
 */
export async function runFeedbackJobs(shopId: string): Promise<number> {
  const jobs = await db()
    .select({
      id: outbox.id,
      feedbackId: feedback.id,
      stars: feedback.stars,
      at: feedback.createdAt,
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
  const rows = jobs
    .filter((j) => isLowRating(j.stars))
    .flatMap((j) =>
      team.map(({ userId }) => ({
        id: notificationIdFor(`feedback-alert:${j.feedbackId}`, userId),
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
