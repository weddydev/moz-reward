import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { canonicalHappyHours, type HappyHours } from "@/lib/loyalty/happy-hour";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { happyHourNotices } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * P3-09 happy-hour start notices (migration 0106): the worker's reads and writes for the minute sweep.
 */

export type HappyHourNoticeRow = typeof happyHourNotices.$inferSelect;

/**
 * Shops whose programme version in force at `now` asks for a start notice (notify on, not paused, with windows), in
 * a state whose offers are listed. Whether a window is running, and the plan wall, are the service's.
 */
export async function shopsWithStartNotice(
  scope: SystemScope,
  now: Date,
): Promise<{ shopId: string; happyHours: HappyHours }[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ shop_id: string; happy_hours: HappyHours }>(sql`
      SELECT cur.shop_id, cur.happy_hours
        FROM (SELECT DISTINCT ON (lp.shop_id) lp.shop_id, lp.happy_hours
                FROM loyalty_programs lp
               WHERE lp.active_from <= ${now.toISOString()}::timestamptz
               ORDER BY lp.shop_id, lp.version DESC) cur
        JOIN shops s ON s.id = cur.shop_id
       WHERE s.status IN ('active', 'expiring', 'grace', 'restricted')
         AND (cur.happy_hours->>'notify')::boolean
         AND NOT (cur.happy_hours->>'paused')::boolean
         AND jsonb_array_length(cur.happy_hours->'windows') > 0
       ORDER BY cur.shop_id`),
  );
  return [...rows].map((r) => ({
    shopId: r.shop_id,
    happyHours: canonicalHappyHours(r.happy_hours),
  }));
}

/** The notice for this run of a window, if the sweep already took it. */
export async function readHappyHourNotice(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
  startsAt: Date,
): Promise<HappyHourNoticeRow | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select()
        .from(happyHourNotices)
        .where(and(eq(happyHourNotices.shopId, shopId), eq(happyHourNotices.startsAt, startsAt)))
        .limit(1),
    tx,
  );
  return row ?? null;
}

export async function insertHappyHourNotice(
  scope: SystemScope,
  tx: Transaction,
  row: Pick<
    HappyHourNoticeRow,
    "id" | "shopId" | "startsAt" | "endsAt" | "percent" | "sendAt" | "status" | "skipReason"
  >,
): Promise<void> {
  await withScope(scope, (q) => q.insert(happyHourNotices).values(row), tx);
}

/** The notice's row, locked for this send step (a second worker waits, then carries on from the cursor). */
export async function lockHappyHourNoticeForSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
): Promise<HappyHourNoticeRow | null> {
  const [row] = await withScope(
    scope,
    (q) => q.select().from(happyHourNotices).where(eq(happyHourNotices.id, id)).for("update"),
    tx,
  );
  return row ?? null;
}

export async function updateHappyHourNoticeSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
  set: {
    status: "sending" | "sent";
    sendCursor?: string | null;
    addRecipients?: number;
    sentAt?: Date;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q
        .update(happyHourNotices)
        .set({
          status: set.status,
          ...(set.sendCursor !== undefined ? { sendCursor: set.sendCursor } : {}),
          ...(set.addRecipients
            ? { recipientCount: sql`${happyHourNotices.recipientCount} + ${set.addRecipients}` }
            : {}),
          ...(set.sentAt ? { sentAt: set.sentAt } : {}),
        })
        .where(eq(happyHourNotices.id, id)),
    tx,
  );
}

/** Notices still going out, oldest first. */
export async function sendingHappyHourNoticeIds(
  scope: SystemScope,
  limit: number,
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: happyHourNotices.id })
      .from(happyHourNotices)
      .where(eq(happyHourNotices.status, "sending"))
      .orderBy(asc(happyHourNotices.sendAt))
      .limit(limit),
  );
  return rows.map((r) => r.id);
}
