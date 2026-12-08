import "server-only";
import { eq, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import { testOwnerDb as db } from "@/server/db/client";
import { notifications, pushSubscriptions } from "@/server/db/schema";
import { NOTIFICATION_TYPES, type NotificationType } from "@/server/notifications/types";
import { sampleNotificationPayloads } from "./notification-samples";

/**
 * P3-07 E2E: notices in one customer's inbox (each type's sample payload, `minutesAgo` before now; newest first by
 * time) and the count of their push subscriptions. The web process has no worker; these are what the producers and
 * the subscribe action leave behind.
 */
/** The test API's limit on `minutesAgo` (25 days). */
export const MAX_MINUTES = 60 * 24 * 25;

export async function seedInbox(
  userId: string,
  shopId: string,
  items: ReadonlyArray<{
    type: NotificationType;
    minutesAgo: number;
    read?: boolean;
    shopless?: boolean;
  }>,
): Promise<string[]> {
  const samples = sampleNotificationPayloads(shopId);
  const now = Date.now();
  // The test database keeps this month's partition and the ones ahead: an older row is moved to just after the
  // month's start, keeping the order of the rows (a larger `minutesAgo` stays older).
  const today = new Date(now);
  const monthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1, 0, 0, 1);
  const rows = items.map((item) => {
    const wanted = now - item.minutesAgo * 60_000;
    const at = new Date(
      wanted >= monthStart ? wanted : monthStart + (MAX_MINUTES - item.minutesAgo),
    );
    return {
      id: newId(),
      userId,
      shopId: item.shopless ? null : shopId,
      type: item.type,
      category: NOTIFICATION_TYPES[item.type].category,
      payload: samples[item.type],
      createdAt: at,
      readAt: item.read ? at : null,
    };
  });
  if (rows.length > 0) await db().insert(notifications).values(rows);
  return rows.map((r) => r.id);
}

export async function pushSubscriptionCount(userId: string): Promise<number> {
  const [row] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId));
  return row?.n ?? 0;
}
