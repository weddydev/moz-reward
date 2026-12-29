import "server-only";
import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import {
  type HappyHours,
  happyHoursFromStored,
  type StoredHappyHours,
} from "@/lib/loyalty/happy-hour";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { happyHourNotices, loyaltyPrograms } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * P3-09 happy-hour start notices (migration 0106): the worker's reads and writes for the minute sweep.
 */

export type HappyHourNoticeRow = typeof happyHourNotices.$inferSelect;

/**
 * Shops whose programme version in force at `now` asks for a start notice (notify on, not paused, with windows), in
 * a state whose offers are listed. A row with a clock always says paused and keeps its real state in `on`
 * (`StoredHappyHours`). Whether a window is running, and the plan wall, are the service's.
 */
export async function shopsWithStartNotice(
  scope: SystemScope,
  now: Date,
): Promise<{ shopId: string; happyHours: HappyHours }[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ shop_id: string; happy_hours: StoredHappyHours }>(sql`
      SELECT cur.shop_id, cur.happy_hours
        FROM (SELECT DISTINCT ON (lp.shop_id) lp.shop_id, lp.happy_hours
                FROM loyalty_programs lp
               WHERE lp.active_from <= ${now.toISOString()}::timestamptz
               ORDER BY lp.shop_id, lp.version DESC) cur
        JOIN shops s ON s.id = cur.shop_id
       WHERE s.status IN ('active', 'expiring', 'grace', 'restricted')
         AND (cur.happy_hours->>'notify')::boolean
         AND CASE WHEN cur.happy_hours->>'clock' IS NULL THEN NOT (cur.happy_hours->>'paused')::boolean
                  ELSE cur.happy_hours->'on' = 'true'::jsonb END
         AND jsonb_array_length(cur.happy_hours->'windows') > 0
       ORDER BY cur.shop_id`),
  );
  return [...rows].map((r) => ({
    shopId: r.shop_id,
    happyHours: happyHoursFromStored(r.happy_hours),
  }));
}

/** The happy hours of the shop's programme version in force at `at` (null before its first version). */
export async function happyHoursInForce(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
  at: Date,
): Promise<HappyHours | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({ happyHours: loyaltyPrograms.happyHours })
        .from(loyaltyPrograms)
        .where(and(eq(loyaltyPrograms.shopId, shopId), lte(loyaltyPrograms.activeFrom, at)))
        .orderBy(desc(loyaltyPrograms.version))
        .limit(1),
    tx,
  );
  return row ? happyHoursFromStored(row.happyHours) : null;
}

/**
 * Of these runs of windows (`shopId`, `startsAt`), the ones that already have a notice, as `shopId|startsAt ms` keys.
 * Read without any lock, so the minute sweep skips them before taking the shop's notice lock (P3-D close review L5);
 * `readHappyHourNotice` under the lock stays the check that counts. Rows go in as JSON (KI-214).
 */
export async function noticedHappyHourRuns(
  scope: SystemScope,
  runs: readonly { shopId: string; startsAt: Date }[],
): Promise<Set<string>> {
  if (runs.length === 0) return new Set();
  const rows = await withScope(scope, (q) =>
    q.execute<{ shop_id: string; starts_ms: string }>(sql`
      SELECT n.shop_id, (extract(epoch FROM n.starts_at) * 1000)::bigint::text AS starts_ms
        FROM jsonb_to_recordset(${JSON.stringify(runs.map((r) => ({ shop_id: r.shopId, starts_at: r.startsAt.toISOString() })))}::jsonb)
             AS r(shop_id uuid, starts_at timestamptz)
        JOIN happy_hour_notices n ON n.shop_id = r.shop_id AND n.starts_at = r.starts_at`),
  );
  return new Set([...rows].map((r) => `${r.shop_id}|${r.starts_ms}`));
}

export const noticedRunKey = (shopId: string, startsAt: Date): string =>
  `${shopId}|${String(startsAt.getTime())}`;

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
