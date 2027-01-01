import "server-only";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { INBOX_PAGE_MAX } from "@/lib/notification-inbox";
import type { AdminScope, CustomerScope, ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { memberships, notifications, shops, shopStaff } from "@/server/db/schema";
import type { NotificationCategory } from "@/server/db/schema/notifications";
import { inShop, ownedBy, poolFor, withScope } from "./_base";
import { partitionMonthsAhead } from "./partitions";

/**
 * Notifications and the membership lookups realtime publishing checks targets with (P1-10). Inserts happen in
 * the producer's transaction (`notify()`); RLS lets a shop's team insert only for its own members or staff.
 */
export type NotificationRow = {
  id: string;
  userId: string;
  shopId: string | null;
  type: string;
  category: NotificationCategory;
  payload: Record<string, unknown>;
  /** Part of the primary key: always set by the app (fixed for idempotent notices), so outbox rows can name it. */
  createdAt: Date;
};

/**
 * Inserts rows; a row whose (id, created_at) already exists is skipped (idempotent notices). No RETURNING: a
 * shop scope may insert but not read the rows it wrote (security design check M3).
 */
// admin-scope: an admin writes only P2-12's notices about the one shop it acted on (RLS names the types and
// checks each recipient belongs to that shop); no rows are read.
export async function insertNotifications(
  // An admin scope only for P2-12's shop notices (RLS `notifications_admin_shop_notice` names the types).
  scope: ShopScope | AdminScope | SystemScope,
  tx: Transaction,
  rows: readonly NotificationRow[],
): Promise<void> {
  if (rows.length === 0) return;
  await withScope(
    scope,
    (q) =>
      q
        .insert(notifications)
        .values(rows.map((r) => ({ ...r })))
        .onConflictDoNothing(),
    tx,
  );
}

/**
 * The same for a job (moz_worker, which reads every row back), returning how many rows were new: an idempotent
 * notice already written (its deterministic id) isn't counted again (P4-09 SHOULD 10: a broadcast's recipients).
 * Request scopes can't use RETURNING here (they don't read other people's notifications).
 */
export async function insertNotificationsCounted(
  scope: SystemScope,
  tx: Transaction,
  rows: readonly NotificationRow[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const inserted = await withScope(
    scope,
    (q) =>
      q
        .insert(notifications)
        .values(rows.map((r) => ({ ...r })))
        .onConflictDoNothing()
        .returning({ id: notifications.id }),
    tx,
  );
  return inserted.length;
}

/**
 * The notices of one type a job wrote about a shop at one fixed time (`dedupe.createdAt`, which also picks the
 * partition): the caller matches the ids against its dedupe key.
 */
export async function noticesWrittenAt(
  scope: SystemScope,
  tx: Transaction,
  at: { type: string; shopId: string; createdAt: Date },
): Promise<{ id: string; userId: string }[]> {
  return withScope(
    scope,
    (q) =>
      q
        .select({ id: notifications.id, userId: notifications.userId })
        .from(notifications)
        .where(
          and(
            eq(notifications.createdAt, at.createdAt),
            eq(notifications.type, at.type),
            eq(notifications.shopId, at.shopId),
          ),
        ),
    tx,
  );
}

/** The ids among `userIds` who are current members or active staff of the scope's shop. */
export async function shopAudience(
  scope: ShopScope,
  tx: Transaction,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const [members, staff] = await withScope(
    scope,
    (q) =>
      Promise.all([
        q
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            inShop(
              memberships.shopId,
              scope,
              inArray(memberships.userId, [...userIds]),
              isNull(memberships.leftAt),
            ),
          ),
        q
          .select({ userId: shopStaff.userId })
          .from(shopStaff)
          .where(
            inShop(
              shopStaff.shopId,
              scope,
              inArray(shopStaff.userId, [...userIds]),
              eq(shopStaff.active, true),
            ),
          ),
      ]),
    tx,
  );
  return new Set([...members, ...staff].map((r) => r.userId));
}

/** The ids among `shopIds` where the customer has a current membership. */
export async function ownMemberShops(
  scope: CustomerScope,
  tx: Transaction,
  shopIds: readonly string[],
): Promise<Set<string>> {
  if (shopIds.length === 0) return new Set();
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ shopId: memberships.shopId })
        .from(memberships)
        .where(
          ownedBy(
            memberships.userId,
            scope,
            inArray(memberships.shopId, [...shopIds]),
            isNull(memberships.leftAt),
          ),
        ),
    tx,
  );
  return new Set(rows.map((r) => r.shopId));
}

/** One keyset page of the shop's current members' user ids (left members excluded), ascending. */
export async function currentMemberPage(
  scope: ShopScope,
  tx: Transaction,
  afterUserId: string | null,
  limit: number,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          inShop(
            memberships.shopId,
            scope,
            isNull(memberships.leftAt),
            afterUserId ? gt(memberships.userId, afterUserId) : undefined,
          ),
        )
        .orderBy(asc(memberships.userId))
        .limit(limit),
    tx,
  );
  return rows.map((r) => r.userId);
}

/** Keyset cursor of the inbox (MUST 14): the row's `created_at` exactly as Postgres printed it, and its id. */
export type InboxCursor = { at: string; id: string };

export type InboxRow = {
  id: string;
  shopId: string | null;
  type: string;
  payload: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date;
};

const inboxColumns = {
  id: notifications.id,
  shopId: notifications.shopId,
  type: notifications.type,
  payload: notifications.payload,
  readAt: notifications.readAt,
  createdAt: notifications.createdAt,
};

/**
 * One page of the caller's own inbox, newest first (P3-07, MUST 14): `user_id = scope.userId` on top of RLS, the
 * types of one filter (null = all), keyset by (created_at, id), at most `INBOX_PAGE_MAX` rows.
 */
export async function listOwnInbox(
  scope: CustomerScope,
  query: { types: readonly string[] | null; before: InboxCursor | null; limit: number },
): Promise<{ rows: InboxRow[]; next: InboxCursor | null }> {
  const limit = Math.min(Math.max(1, Math.trunc(query.limit)), INBOX_PAGE_MAX);
  const { before, types } = query;
  if (types !== null && types.length === 0) return { rows: [], next: null };
  const found = await withScope(scope, (q) =>
    q
      .select({ ...inboxColumns, at: sql<string>`${notifications.createdAt}::text` })
      .from(notifications)
      .where(
        ownedBy(
          notifications.userId,
          scope,
          types ? inArray(notifications.type, [...types]) : undefined,
          before
            ? sql`(${notifications.createdAt}, ${notifications.id}) < (${before.at}::timestamptz, ${before.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(sql`${notifications.createdAt} DESC`, sql`${notifications.id} DESC`)
      .limit(limit + 1),
  );
  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map(({ at: _at, ...row }) => row),
    next: found.length > limit && last ? { at: last.at, id: last.id } : null,
  };
}

/** One of the caller's own notifications; null for an unknown id and for anyone else's (the same answer). */
export async function readOwnNotification(
  scope: CustomerScope,
  id: string,
): Promise<InboxRow | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select(inboxColumns)
      .from(notifications)
      .where(ownedBy(notifications.userId, scope, eq(notifications.id, id)))
      .limit(1),
  );
  return row ?? null;
}

/** The caller's own unread notifications counted per type (the bell, the nav count and the filter chips). */
export async function countOwnUnreadByType(
  scope: CustomerScope,
): Promise<Array<{ type: string; n: number }>> {
  return withScope(scope, (q) =>
    q
      .select({ type: notifications.type, n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(ownedBy(notifications.userId, scope, isNull(notifications.readAt)))
      .groupBy(notifications.type),
  );
}

/**
 * Marks one of the caller's own notifications read: "read" now, "already" when it was, "missing" when no such row is
 * theirs (an unknown id and another user's id answer the same).
 */
export async function markOwnNotificationRead(
  scope: CustomerScope,
  id: string,
): Promise<"read" | "already" | "missing"> {
  return withScope(scope, async (q) => {
    const updated = await q
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(
        ownedBy(
          notifications.userId,
          scope,
          eq(notifications.id, id),
          isNull(notifications.readAt),
        ),
      )
      .returning({ id: notifications.id });
    if (updated.length > 0) return "read";
    const [seen] = await q
      .select({ id: notifications.id })
      .from(notifications)
      .where(ownedBy(notifications.userId, scope, eq(notifications.id, id)))
      .limit(1);
    return seen ? "already" : "missing";
  });
}

/** "Mark all read": only the caller's own unread rows (MUST 14); how many changed. */
export async function markAllOwnNotificationsRead(scope: CustomerScope): Promise<number> {
  const rows = await withScope(scope, (q) =>
    q
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(ownedBy(notifications.userId, scope, isNull(notifications.readAt)))
      .returning({ id: notifications.id }),
  );
  return rows.length;
}

/** Public name and country of the shops the inbox rows mention (`shops_public`: any shop past registration). */
export async function inboxShops(
  scope: CustomerScope,
  shopIds: readonly string[],
): Promise<Map<string, { name: string; country: string }>> {
  if (shopIds.length === 0) return new Map();
  const rows = await withScope(scope, (q) =>
    q
      .select({
        id: shops.id,
        name: shops.name,
        tradingName: shops.tradingName,
        country: shops.country,
      })
      .from(shops)
      .where(inArray(shops.id, [...shopIds] as ShopId[])),
  );
  return new Map(rows.map((r) => [r.id, { name: r.tradingName ?? r.name, country: r.country }]));
}

/** The recipient's own notifications, newest first (the inbox UI arrives with P3-07). */
export async function listOwnNotifications(
  scope: CustomerScope,
  limit = 20,
): Promise<
  Array<{
    id: string;
    type: string;
    payload: Record<string, unknown>;
    readAt: Date | null;
    createdAt: Date;
  }>
> {
  return withScope(scope, (q) =>
    q
      .select({
        id: notifications.id,
        type: notifications.type,
        payload: notifications.payload,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(ownedBy(notifications.userId, scope))
      .orderBy(sql`${notifications.createdAt} DESC`)
      .limit(limit),
  );
}

const unreadFeedbackAlerts = (scope: CustomerScope, shopId: string) =>
  ownedBy(
    notifications.userId,
    scope,
    eq(notifications.shopId, shopId),
    eq(notifications.type, "feedback_alert"),
    isNull(notifications.readAt),
  );

/** The caller's own unread low-rating alerts from one shop: the badge on Feedback (P3-03). */
export async function countFeedbackAlerts(scope: CustomerScope, shopId: string): Promise<number> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(unreadFeedbackAlerts(scope, shopId)),
  );
  return row?.n ?? 0;
}

export async function markFeedbackAlertsRead(scope: CustomerScope, shopId: string): Promise<void> {
  await withScope(scope, (q) =>
    q.update(notifications).set({ readAt: new Date() }).where(unreadFeedbackAlerts(scope, shopId)),
  );
}

/** Creates this month's and the next `months` monthly partitions if missing (worker only); returns how many. */
export async function ensureNotificationPartitions(
  scope: SystemScope,
  months: number,
): Promise<number> {
  const [row] = await withScope(scope, (q) =>
    q.execute<{ created: number }>(
      sql`SELECT public.ensure_notifications_partitions(${months}) AS created`,
    ),
  );
  return row?.created ?? 0;
}

/** How many whole months after the current one already have a notifications partition (health monitor). */
export function notificationMonthsAhead(scope: SystemScope): Promise<number> {
  return partitionMonthsAhead(scope, "notifications");
}

/**
 * P2-11 (C-89): the notification an `email:notification` job names, read by the email job (system scope): the
 * row must be the job's own recipient's (id, created_at and user all match), else null.
 */
export async function notificationForEmail(
  scope: SystemScope,
  key: { id: string; userId: string; createdAt: Date },
): Promise<Pick<NotificationRow, "type" | "shopId" | "payload"> | null> {
  const [row] = await poolFor(scope)
    .select({
      type: notifications.type,
      shopId: notifications.shopId,
      payload: notifications.payload,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.id, key.id),
        eq(notifications.createdAt, key.createdAt),
        eq(notifications.userId, key.userId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * P2-11 (C-89): is the user, right now, in this shop's audience: an active owner (`shop_owners`) or any active
 * staff member (`shop_team`)? The email job asks before it reads any address.
 */
export async function inShopEmailAudience(
  scope: SystemScope,
  input: { userId: string; shopId: string; audience: "shop_owners" | "shop_team" },
): Promise<boolean> {
  const [row] = await poolFor(scope)
    .select({ userId: shopStaff.userId })
    .from(shopStaff)
    .where(
      and(
        eq(shopStaff.shopId, input.shopId),
        eq(shopStaff.userId, input.userId),
        eq(shopStaff.active, true),
        ...(input.audience === "shop_owners" ? [eq(shopStaff.role, "owner")] : []),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** P2-11: a shop's display name for an email the system sends about it (system scope). */
export async function shopNameForEmail(scope: SystemScope, shopId: string): Promise<string | null> {
  const [row] = await poolFor(scope)
    .select({ name: shops.name })
    .from(shops)
    .where(eq(shops.id, shopId as typeof shops.$inferSelect.id))
    .limit(1);
  return row?.name ?? null;
}
