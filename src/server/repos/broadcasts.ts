import "server-only";
import { desc, sql } from "drizzle-orm";
import { REVIEW_SHOP_ID } from "@/server/auth/review-account";
import type { AdminScope, ShopReadScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { type BroadcastStatus, broadcasts } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * Platform broadcasts (P4-09; migration 0132). The admin owner inserts and cancels (RLS `broadcasts_admin_*`, column
 * grants, `broadcasts_status_guard` by the database clock); the send job (moz_worker) reads due rows, pages the shops
 * in id order, writes `broadcast_shops` and moves the row on. Every "is it due" question is asked of the database
 * clock (`clock_timestamp()`), never the web server's (security design check SHOULD 9).
 */

export type BroadcastRow = {
  id: string;
  title: string;
  body: string;
  sendAt: Date;
  showUntil: Date;
  status: BroadcastStatus;
  sendCursor: string | null;
  shopsReached: number;
  recipients: number;
  createdBy: string | null;
  cancelledBy: string | null;
  cancelledAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
};

const ROW = {
  id: broadcasts.id,
  title: broadcasts.title,
  body: broadcasts.body,
  sendAt: broadcasts.sendAt,
  showUntil: broadcasts.showUntil,
  status: broadcasts.status,
  sendCursor: broadcasts.sendCursor,
  shopsReached: broadcasts.shopsReached,
  recipients: broadcasts.recipients,
  createdBy: broadcasts.createdBy,
  cancelledBy: broadcasts.cancelledBy,
  cancelledAt: broadcasts.cancelledAt,
  sentAt: broadcasts.sentAt,
  createdAt: broadcasts.createdAt,
};

type Raw<T> = T[] & Iterable<T>;
const asDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/**
 * One transaction at a time decides "how many wait to send" and inserts (SHOULD 11): a transaction-scoped advisory
 * lock on a fixed key, released at commit or rollback.
 */
// admin-scope: a lock on a fixed key; reads and writes no row
export async function lockBroadcastCreate(scope: AdminScope, tx: Transaction): Promise<void> {
  await withScope(
    scope,
    (q) => q.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('broadcast-create', 0))`),
    tx,
  );
}

/** Broadcasts waiting to send (scheduled, or a send in progress). */
// admin-scope: platform broadcasts are global rows (admin owner only, RLS), no shop or person data
export async function countWaitingBroadcasts(scope: AdminScope, tx: Transaction): Promise<number> {
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(
        sql`SELECT count(*)::integer AS n FROM broadcasts WHERE status IN ('scheduled', 'sending')`,
      ),
    tx,
  )) as unknown as Raw<{ n: number }>;
  return rows[0]?.n ?? 0;
}

/**
 * The admin owner's new broadcast (status scheduled; RLS and the guard check the author is the caller). `sendAt`
 * null = "Send now": the database's own time (the job's due check reads the same clock). The banner shows `showDays`
 * whole days after the send.
 */
// admin-scope: the admin owner's audited insert of one global row
export async function insertBroadcast(
  scope: AdminScope,
  tx: Transaction,
  row: { id: string; title: string; body: string; sendAt: Date | null; showDays: number },
): Promise<{ sendAt: Date; showUntil: Date }> {
  const sendAt = row.sendAt === null ? sql`now()` : sql`${row.sendAt.toISOString()}::timestamptz`;
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO broadcasts (id, title, body, send_at, show_until, status, created_by)
        VALUES (${row.id}::uuid, ${row.title}, ${row.body}, ${sendAt},
                ${sendAt} + make_interval(days => ${row.showDays}::integer), 'scheduled', ${scope.userId}::uuid)
        RETURNING send_at, show_until`),
    tx,
  )) as unknown as Raw<{ send_at: Date | string; show_until: Date | string }>;
  const [r] = rows;
  if (!r) throw new Error("insertBroadcast: no row");
  return { sendAt: asDate(r.send_at), showUntil: asDate(r.show_until) };
}

export type CancelLock = { id: string; status: BroadcastStatus; sendAt: Date; ahead: boolean };

/** The row locked for a cancel, and whether its send time is still ahead by the database clock (in the lock). */
// admin-scope: the admin owner's locked read of one global row before cancelling it
export async function lockBroadcastForCancel(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<CancelLock | null> {
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        SELECT id, status, send_at, send_at > clock_timestamp() AS ahead
          FROM broadcasts WHERE id = ${id}::uuid FOR UPDATE`),
    tx,
  )) as unknown as Raw<{
    id: string;
    status: BroadcastStatus;
    send_at: Date | string;
    ahead: boolean;
  }>;
  const [r] = rows;
  return r ? { id: r.id, status: r.status, sendAt: asDate(r.send_at), ahead: r.ahead } : null;
}

/** Cancels a scheduled broadcast whose time is still ahead; false when it no longer is (the guard repeats it). */
// admin-scope: the admin owner's audited update of one global row
export async function cancelBroadcastRow(
  scope: AdminScope,
  tx: Transaction,
  id: string,
): Promise<boolean> {
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        UPDATE broadcasts SET status = 'cancelled', cancelled_by = ${scope.userId}::uuid, cancelled_at = clock_timestamp()
         WHERE id = ${id}::uuid AND status = 'scheduled' AND send_at > clock_timestamp()
        RETURNING id`),
    tx,
  )) as unknown as Raw<{ id: string }>;
  return rows.length === 1;
}

/** The admin page's list: newest send time first. */
// admin-scope: platform broadcasts are global rows (admin owner only, RLS), no shop or person data
export async function listBroadcasts(scope: AdminScope, limit: number): Promise<BroadcastRow[]> {
  return withScope(scope, (q) =>
    q
      .select(ROW)
      .from(broadcasts)
      .orderBy(desc(broadcasts.sendAt), desc(broadcasts.id))
      .limit(limit),
  );
}

// ── the send job (moz_worker) ───────────────────────────────────────────────────────────────────────────────

/** Broadcasts due by the database clock: scheduled ones, and sends a crash left in progress (MUST 5). */
export async function dueBroadcastIds(scope: SystemScope, limit: number): Promise<string[]> {
  const rows = (await withScope(scope, (q) =>
    q.execute(sql`
      SELECT id FROM broadcasts
       WHERE status IN ('scheduled', 'sending') AND send_at <= clock_timestamp()
       ORDER BY send_at, id LIMIT ${limit}`),
  )) as unknown as Raw<{ id: string }>;
  return [...rows].map((r) => r.id);
}

export type SendLock = Pick<
  BroadcastRow,
  "id" | "title" | "body" | "sendAt" | "status" | "sendCursor" | "shopsReached" | "recipients"
> & { due: boolean };

/** The row locked for one page of the send, and whether it is due by the database clock (in the lock). */
export async function lockBroadcastForSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
): Promise<SendLock | null> {
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        SELECT id, title, body, send_at, status, send_cursor, shops_reached, recipients,
               send_at <= clock_timestamp() AS due
          FROM broadcasts WHERE id = ${id}::uuid FOR UPDATE`),
    tx,
  )) as unknown as Raw<{
    id: string;
    title: string;
    body: string;
    send_at: Date | string;
    status: BroadcastStatus;
    send_cursor: string | null;
    shops_reached: number;
    recipients: number;
    due: boolean;
  }>;
  const [r] = rows;
  return r
    ? {
        id: r.id,
        title: r.title,
        body: r.body,
        sendAt: asDate(r.send_at),
        status: r.status,
        sendCursor: r.send_cursor,
        shopsReached: r.shops_reached,
        recipients: r.recipients,
        due: r.due,
      }
    : null;
}

export type BroadcastShop = {
  id: string;
  status: "pending" | "active" | "expiring" | "grace" | "restricted" | "suspended" | "closed";
  plan: { type: "monthly" | "lifetime"; expiresOn: string | null } | null;
};

/**
 * The next page of shops after `after`, in id order (keyset paging in SQL, MUST 4): shops a broadcast can never reach
 * (pending, suspended, closed) are left out here; the caller still checks each shop's effective status against the
 * plan matrix. The page's last id is the next cursor, and a page shorter than `limit` is the last.
 */
export async function broadcastShopPage(
  scope: SystemScope,
  tx: Transaction,
  after: string | null,
  limit: number,
): Promise<BroadcastShop[]> {
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        SELECT s.id, s.status, p.type AS plan_type, p.expires_on
          FROM shops s LEFT JOIN plans p ON p.shop_id = s.id
         WHERE s.id > coalesce(${after}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
           AND s.status NOT IN ('pending', 'suspended', 'closed')
           AND s.id <> ${REVIEW_SHOP_ID}::uuid
         ORDER BY s.id LIMIT ${limit}`),
    tx,
  )) as unknown as Raw<{
    id: string;
    status: BroadcastShop["status"];
    plan_type: "monthly" | "lifetime" | null;
    expires_on: string | null;
  }>;
  return [...rows].map((r) => ({
    id: r.id,
    status: r.status,
    plan: r.plan_type === null ? null : { type: r.plan_type, expiresOn: r.expires_on },
  }));
}

/** Records delivery to each shop; returns the shops newly reached (a shop already reached isn't again). */
export async function insertBroadcastShops(
  scope: SystemScope,
  tx: Transaction,
  broadcastId: string,
  shopIds: readonly string[],
): Promise<string[]> {
  if (shopIds.length === 0) return [];
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO broadcast_shops (broadcast_id, shop_id)
        SELECT ${broadcastId}::uuid, s FROM unnest(${sql.param([...shopIds])}::uuid[]) AS s
        ON CONFLICT DO NOTHING
        RETURNING shop_id`),
    tx,
  )) as unknown as Raw<{ shop_id: string }>;
  return [...rows].map((r) => r.shop_id);
}

/**
 * The people a broadcast reaches at these shops (SHOULD 10): each active team member (owner or staff) once, whose
 * account is neither blocked nor erased.
 */
export async function broadcastRecipients(
  scope: SystemScope,
  tx: Transaction,
  shopIds: readonly string[],
): Promise<string[]> {
  if (shopIds.length === 0) return [];
  const rows = (await withScope(
    scope,
    (q) =>
      q.execute(sql`
        SELECT DISTINCT ss.user_id FROM shop_staff ss JOIN users u ON u.id = ss.user_id
         WHERE ss.shop_id = ANY(${sql.param([...shopIds])}::uuid[]) AND ss.active
           AND u.blocked_at IS NULL AND u.erased_at IS NULL
         ORDER BY ss.user_id`),
    tx,
  )) as unknown as Raw<{ user_id: string }>;
  return [...rows].map((r) => r.user_id);
}

/**
 * One page's progress: the status (sending, or sent on the last page), the cursor and the counts added. The guard
 * allows only scheduled → sending → (sending →) sent, once due, counts never going down (MUST 5).
 */
export async function updateBroadcastSend(
  scope: SystemScope,
  tx: Transaction,
  id: string,
  set: {
    status: "sending" | "sent";
    sendCursor?: string | null;
    addShops?: number;
    addRecipients?: number;
  },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(sql`
        UPDATE broadcasts
           SET status = ${set.status},
               send_cursor = ${set.sendCursor === undefined ? sql`send_cursor` : sql`${set.sendCursor}::uuid`},
               shops_reached = shops_reached + ${set.addShops ?? 0}::integer,
               recipients = recipients + ${set.addRecipients ?? 0}::integer,
               sent_at = ${set.status === "sent" ? sql`clock_timestamp()` : sql`NULL`}
         WHERE id = ${id}::uuid`),
    tx,
  );
}

// ── the dashboard banner (shop team, or an admin viewing as the shop) ───────────────────────────────────────

export type BroadcastBanner = { title: string; body: string; showUntil: Date };

/**
 * The newest broadcast delivered to the scope's shop whose banner still shows (RLS: sent, delivered to
 * `app_read_shop_id()`, before `show_until`), title, body and end only: never who wrote or cancelled it (SHOULD 12).
 */
export async function readBroadcastBanner(scope: ShopReadScope): Promise<BroadcastBanner | null> {
  const rows = (await withScope(scope, (q) =>
    q.execute(sql`
      SELECT b.title, b.body, b.show_until FROM broadcasts b
       WHERE b.status = 'sent' AND now() < b.show_until
         AND EXISTS (SELECT 1 FROM broadcast_shops s WHERE s.broadcast_id = b.id AND s.shop_id = ${scope.shopId}::uuid)
       ORDER BY b.sent_at DESC, b.id DESC LIMIT 1`),
  )) as unknown as Raw<{ title: string; body: string; show_until: Date | string }>;
  const [r] = rows;
  return r ? { title: r.title, body: r.body, showUntil: asDate(r.show_until) } : null;
}
