import "server-only";
import { and, eq, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { newId } from "@/lib/id";
import type { MarketingCategory } from "@/lib/notification-preferences";
import type { SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { pushDeliveries, pushSubscriptions, shops } from "@/server/db/schema";
import type { NotificationCategory } from "@/server/db/schema/notifications";
import type { PushDeliveryStatus } from "@/server/db/schema/push";
import { MAX_PUSH_ATTEMPTS } from "@/server/notifications/push-status";
import { withScope } from "./_base";
import { memberAcceptsMarketing } from "./marketing";

/**
 * The push dispatcher's reads and writes (P3-07 step B; security design MUSTs 7, 9–11). Worker only (moz_worker):
 * `push_deliveries` and `marketing_push_ledger` have no other reader or writer. A device counts only while the session
 * that bound it is live (`expires_at > now`; a signed-out or revoked session is already gone with its rows). That is
 * the 30-day expiry only: a team session past its own limit (12 h, 2 h for an admin; checked when a page reads it)
 * still counts here (FOLLOWUPS, P5-13 review M2). A team account's session (any shop or admin team row, active or not,
 * as `privilegedKind`) counts only once it passed its second factor (P5-14); a customer's always does.
 */
const sessionTakesPush = (at: SQL): SQL => sql`(ss.expires_at > ${at} AND (ss.mfa_verified OR NOT (
  EXISTS (SELECT 1 FROM shop_staff t WHERE t.user_id = ss.user_id)
  OR EXISTS (SELECT 1 FROM admin_members a WHERE a.user_id = ss.user_id))))`;

export type PushNotificationRow = {
  id: string;
  userId: string;
  shopId: string | null;
  type: string;
  category: NotificationCategory;
  payload: Record<string, unknown>;
};

/** The notifications a push job names (the job carries ids and their shared creation time, the partition key). */
export async function readNotificationsForPush(
  scope: SystemScope,
  ids: readonly string[],
  createdAt: Date,
): Promise<PushNotificationRow[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{
      id: string;
      user_id: string;
      shop_id: string | null;
      type: string;
      category: NotificationCategory;
      payload: Record<string, unknown>;
    }>(sql`
      SELECT id, user_id, shop_id, type, category, payload FROM notifications
       WHERE id = ANY(${sql.param([...ids])}::uuid[]) AND created_at = ${createdAt.toISOString()}::timestamptz
       ORDER BY user_id, id`),
  );
  return [...rows].map((r) => ({
    id: r.id,
    userId: r.user_id,
    shopId: r.shop_id,
    type: r.type,
    category: r.category,
    payload: r.payload,
  }));
}

/** The shops a push job's rows name: the name the push shows, and the country whose clock its quiet hours run on. */
export async function pushShopsById(
  scope: SystemScope,
  shopIds: readonly string[],
): Promise<Map<string, { name: string; country: string }>> {
  if (shopIds.length === 0) return new Map();
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: shops.id, name: shops.name, country: shops.country })
      .from(shops)
      .where(inArray(shops.id, [...new Set(shopIds)] as ShopId[])),
  );
  return new Map(rows.map((r) => [r.id, { name: r.name, country: r.country }]));
}

export type OfferContent = {
  shopId: string;
  live: boolean;
  endsAt: Date | null;
  adultsOnly: boolean;
};

/** What a marketing push is about: its offer, live (published, not ended, removed or past its end) or not. */
export async function offerContentById(
  scope: SystemScope,
  tx: Transaction,
  offerIds: readonly string[],
  now: Date,
): Promise<Map<string, OfferContent>> {
  if (offerIds.length === 0) return new Map();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        id: string;
        shop_id: string;
        live: boolean;
        ends_at: string | null;
        age_restricted: boolean;
      }>(sql`
        SELECT id, shop_id, ends_at, age_restricted,
               (status = 'live' AND removed_at IS NULL AND ended_at IS NULL
                AND (ends_at IS NULL OR ends_at > ${now.toISOString()}::timestamptz)) AS live
          FROM offers WHERE id = ANY(${sql.param([...new Set(offerIds)])}::uuid[])`),
    tx,
  );
  return new Map(
    [...rows].map((r) => [
      r.id,
      {
        shopId: r.shop_id,
        live: r.live,
        endsAt: r.ends_at === null ? null : new Date(r.ends_at),
        adultsOnly: r.age_restricted,
      },
    ]),
  );
}

export type AnnouncementContent = { shopId: string; adultsOnly: boolean; offerLive: boolean };

/**
 * P3-08: what an announcement's push is about. Only an announcement that went out (sending or sent) is pushed; it is
 * for adults only when its linked offer is age-restricted (whether or not that offer is still live). `offerLive`: the
 * linked offer is still running now, so the push may open it (a push held to 08:00 re-reads this at its release).
 */
export async function announcementContentById(
  scope: SystemScope,
  tx: Transaction,
  announcementIds: readonly string[],
  now: Date,
): Promise<Map<string, AnnouncementContent>> {
  if (announcementIds.length === 0) return new Map();
  const at = now.toISOString();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string; shop_id: string; adults_only: boolean; offer_live: boolean }>(sql`
        SELECT a.id, a.shop_id, (a.adults_only OR coalesce(o.age_restricted, false)) AS adults_only,
               coalesce(o.status = 'live' AND o.removed_at IS NULL AND o.ended_at IS NULL
                        AND o.starts_at <= ${at}::timestamptz AND o.ends_at > ${at}::timestamptz, false)
                 AS offer_live
          FROM announcements a LEFT JOIN offers o ON o.id = a.offer_id AND o.shop_id = a.shop_id
         WHERE a.id = ANY(${sql.param([...new Set(announcementIds)])}::uuid[])
           AND a.status IN ('sending', 'sent')`),
    tx,
  );
  return new Map(
    [...rows].map((r) => [
      r.id,
      { shopId: r.shop_id, adultsOnly: r.adults_only, offerLive: r.offer_live },
    ]),
  );
}

/** Of `userIds`, those who still consent to this shop's marketing in `category` (MUST 9: at send time). */
export async function marketingPushRecipients(
  scope: SystemScope,
  tx: Transaction,
  input: {
    shopId: string;
    userIds: readonly string[];
    category: MarketingCategory;
    adultsOnly: boolean;
  },
): Promise<string[]> {
  if (input.userIds.length === 0) return [];
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string }>(sql`
        SELECT m.user_id FROM memberships m
         WHERE m.shop_id = ${input.shopId}::uuid
           AND m.user_id = ANY(${sql.param([...new Set(input.userIds)])}::uuid[])
           AND ${memberAcceptsMarketing(input.adultsOnly, input.category)}`),
    tx,
  );
  return [...rows].map((r) => r.user_id);
}

/** The cross-shop marketing cap (PRODUCT §9): 5 pushes per customer per rolling 7 days, whichever shops sent them. */
export const MARKETING_PUSH_CAP = 5;

/** One user's cap at a time; callers lock users in ascending id order, so parallel batches can't deadlock. */
export async function lockPushCap(
  scope: SystemScope,
  tx: Transaction,
  userId: string,
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`push-cap:${userId}`}, 0))`),
    tx,
  );
}

/**
 * Counts this notification against the user's cap, once (whatever the number of devices), and only when a live device
 * exists. True when it may go: already counted (a re-run), or under the cap now. Call under `lockPushCap`.
 */
export async function admitToPushCap(
  scope: SystemScope,
  tx: Transaction,
  input: { userId: string; notificationId: string; shopId: string; now: Date },
): Promise<boolean> {
  const at = sql`${input.now.toISOString()}::timestamptz`;
  const [row] = await withScope(
    scope,
    (q) =>
      q.execute<{ ok: boolean }>(sql`
        WITH counted AS (
          SELECT 1 FROM marketing_push_ledger
           WHERE user_id = ${input.userId}::uuid AND notification_id = ${input.notificationId}::uuid
        ), added AS (
          INSERT INTO marketing_push_ledger (user_id, notification_id, shop_id, sent_at)
          SELECT ${input.userId}::uuid, ${input.notificationId}::uuid, ${input.shopId}::uuid, ${at}
           WHERE NOT EXISTS (SELECT 1 FROM counted)
             AND (SELECT count(*) FROM marketing_push_ledger l
                   WHERE l.user_id = ${input.userId}::uuid AND l.sent_at > ${at} - interval '7 days'
                     AND l.sent_at <= ${at}) < ${MARKETING_PUSH_CAP}
             AND EXISTS (SELECT 1 FROM push_subscriptions s JOIN sessions ss ON ss.id = s.session_id
                          WHERE s.user_id = ${input.userId}::uuid AND ${sessionTakesPush(at)})
          ON CONFLICT DO NOTHING
          RETURNING 1
        )
        SELECT EXISTS (SELECT 1 FROM counted) OR EXISTS (SELECT 1 FROM added) AS ok`),
    tx,
  );
  return row?.ok === true;
}

/**
 * One delivery row per (notification, live device) of these users, committed before anything is sent (MUST 10);
 * a re-run adds none twice.
 */
export async function insertPushDeliveries(
  scope: SystemScope,
  tx: Transaction,
  targets: readonly { notificationId: string; userId: string }[],
  now: Date,
): Promise<void> {
  if (targets.length === 0) return;
  const devices = await withScope(
    scope,
    (q) =>
      q.execute<{ id: string; user_id: string }>(sql`
        SELECT s.id, s.user_id FROM push_subscriptions s JOIN sessions ss ON ss.id = s.session_id
         WHERE s.user_id = ANY(${sql.param([...new Set(targets.map((t) => t.userId))])}::uuid[])
           AND ${sessionTakesPush(sql`${now.toISOString()}::timestamptz`)}`),
    tx,
  );
  const byUser = new Map<string, string[]>();
  for (const d of devices) byUser.set(d.user_id, [...(byUser.get(d.user_id) ?? []), d.id]);
  const rows = targets.flatMap((t) =>
    (byUser.get(t.userId) ?? []).map((subscriptionId) => ({
      id: newId(),
      notificationId: t.notificationId,
      subscriptionId,
      userId: t.userId,
    })),
  );
  if (rows.length === 0) return;
  await withScope(scope, (q) => q.insert(pushDeliveries).values(rows).onConflictDoNothing(), tx);
}

export type PendingDelivery = {
  id: string;
  notificationId: string;
  userId: string;
  subscriptionId: string;
  attempts: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The session that bound the device still takes push (`sessionTakesPush`). */
  live: boolean;
};

/** The next page (by id) of this job's pending deliveries no other attempt holds right now and with an attempt left. */
export async function pendingPushDeliveries(
  scope: SystemScope,
  input: {
    notificationIds: readonly string[];
    after: string | null;
    limit: number;
    now: Date;
  },
): Promise<PendingDelivery[]> {
  const at = sql`${input.now.toISOString()}::timestamptz`;
  const rows = await withScope(scope, (q) =>
    q.execute<{
      id: string;
      notification_id: string;
      user_id: string;
      subscription_id: string;
      attempts: number;
      endpoint: string;
      p256dh: string;
      auth: string;
      live: boolean;
    }>(sql`
      SELECT d.id, d.notification_id, d.user_id, d.subscription_id, d.attempts, s.endpoint, s.p256dh, s.auth,
             ${sessionTakesPush(at)} AS live
        FROM push_deliveries d
        JOIN push_subscriptions s ON s.id = d.subscription_id
        JOIN sessions ss ON ss.id = s.session_id
       WHERE d.notification_id = ANY(${sql.param([...input.notificationIds])}::uuid[])
         AND d.status = 'pending' AND (d.claimed_until IS NULL OR d.claimed_until <= ${at})
         AND d.attempts < ${MAX_PUSH_ATTEMPTS}
         AND (${input.after}::uuid IS NULL OR d.id > ${input.after}::uuid)
       ORDER BY d.id LIMIT ${input.limit}`),
  );
  return [...rows].map((r) => ({
    id: r.id,
    notificationId: r.notification_id,
    userId: r.user_id,
    subscriptionId: r.subscription_id,
    attempts: r.attempts,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    live: r.live,
  }));
}

/**
 * Deliveries whose last allowed attempt never settled (the worker died after claiming it) become `failed` once that
 * attempt's lease is over: another claim would break the attempts limit, and leaving them pending would hold the job.
 * Returns how many.
 */
export async function failExhaustedPushDeliveries(
  scope: SystemScope,
  input: { notificationIds: readonly string[]; now: Date },
): Promise<number> {
  const at = sql`${input.now.toISOString()}::timestamptz`;
  const rows = await withScope(scope, (q) =>
    q.execute<{ id: string }>(sql`
      UPDATE push_deliveries SET status = 'failed', claimed_until = NULL
       WHERE notification_id = ANY(${sql.param([...input.notificationIds])}::uuid[]) AND status = 'pending'
         AND attempts >= ${MAX_PUSH_ATTEMPTS} AND (claimed_until IS NULL OR claimed_until <= ${at})
      RETURNING id`),
  );
  return [...rows].length;
}

/** The earliest moment a lease held by another attempt on this job's deliveries ends (null: none held). */
export async function heldPushDeliveriesUntil(
  scope: SystemScope,
  notificationIds: readonly string[],
  now: Date,
): Promise<Date | null> {
  const [row] = await withScope(scope, (q) =>
    q.execute<{ until: string | null }>(sql`
      SELECT min(claimed_until) AS until FROM push_deliveries
       WHERE notification_id = ANY(${sql.param([...notificationIds])}::uuid[]) AND status = 'pending'
         AND claimed_until > ${now.toISOString()}::timestamptz`),
  );
  return row?.until ? new Date(row.until) : null;
}

/**
 * Claims one attempt (attempts + 1, a lease) if nobody else did; false when another attempt got there first, or the
 * delivery has no attempt left.
 */
export async function claimPushDelivery(
  scope: SystemScope,
  input: { id: string; attempts: number; until: Date },
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(pushDeliveries)
      .set({ attempts: input.attempts + 1, claimedUntil: input.until })
      .where(
        and(
          eq(pushDeliveries.id, input.id),
          eq(pushDeliveries.status, "pending"),
          eq(pushDeliveries.attempts, input.attempts),
          lt(pushDeliveries.attempts, MAX_PUSH_ATTEMPTS),
        ),
      )
      .returning({ id: pushDeliveries.id }),
  );
  return rows.length === 1;
}

/**
 * Settles an attempt: sent, failed, dropped, or back to pending for a retry (the lease ends either way). Only the
 * attempt that holds the latest claim settles (`attempts` = the number it claimed): a slow attempt whose lease ran out
 * and was claimed again changes nothing. True when it settled.
 */
export async function settlePushDelivery(
  scope: SystemScope,
  input: {
    id: string;
    attempts: number;
    status: Exclude<PushDeliveryStatus, "gone">;
    sentAt?: Date;
  },
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .update(pushDeliveries)
      .set({ status: input.status, claimedUntil: null, sentAt: input.sentAt ?? null })
      .where(
        and(
          eq(pushDeliveries.id, input.id),
          eq(pushDeliveries.status, "pending"),
          eq(pushDeliveries.attempts, input.attempts),
        ),
      )
      .returning({ id: pushDeliveries.id }),
  );
  return rows.length === 1;
}

export async function dropPushDeliveries(
  scope: SystemScope,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await withScope(scope, (q) =>
    q
      .update(pushDeliveries)
      .set({ status: "dropped", claimedUntil: null })
      .where(and(inArray(pushDeliveries.id, [...ids]), eq(pushDeliveries.status, "pending"))),
  );
}

/** A 404/410: the push service forgot the device, so do we (its delivery rows go with it). */
export async function deletePushSubscription(
  scope: SystemScope,
  subscriptionId: string,
): Promise<void> {
  await withScope(scope, (q) =>
    q.delete(pushSubscriptions).where(eq(pushSubscriptions.id, subscriptionId)),
  );
}

export async function touchPushSubscription(
  scope: SystemScope,
  subscriptionId: string,
  now: Date,
): Promise<void> {
  await withScope(scope, (q) =>
    q
      .update(pushSubscriptions)
      .set({
        lastUsedAt: sql`greatest(${pushSubscriptions.lastUsedAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(eq(pushSubscriptions.id, subscriptionId)),
  );
}
