import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { AdminScope, ViewAsScope } from "@/server/authz/scope";
import { shops } from "@/server/db/schema/core";
import { adminViewSessions, type ViewAsEndReason } from "@/server/db/schema/shop-admin";
import { audit } from "@/server/services/audit";
import { transaction, withScope } from "./_base";

/**
 * View as shop (P2-12 step C, plan §3). The rows live in `admin_view_sessions` (migration 0060): an admin
 * owner/support reads, opens and ends only their own (RLS), the database sets the times and refuses a start from a
 * shop member or a foreign session (guard), and the session trigger ends a row when its auth session goes.
 * admin-scope: every query here is filtered to the caller's own rows; nothing reads another admin's views.
 */
export type OpenViewSession = {
  id: string;
  shopId: string;
  shopName: string;
  startedAt: Date;
  expiresAt: Date;
  /** The 30 minutes are over; the row is ended lazily (`expired`) on the next request [20]. */
  expired: boolean;
};

/** The caller's open view, if it was opened from this auth session. */
export function readOpenViewSession(
  scope: AdminScope,
  authSessionId: string,
): Promise<OpenViewSession | null> {
  // admin-scope: the caller's own view row (RLS: own rows only), never another shop's data
  return withScope(scope, async (q) => {
    const [row] = await q
      .select({
        id: adminViewSessions.id,
        shopId: adminViewSessions.shopId,
        shopName: shops.name,
        startedAt: adminViewSessions.startedAt,
        expiresAt: adminViewSessions.expiresAt,
        expired: sql<boolean>`${adminViewSessions.expiresAt} <= now()`,
      })
      .from(adminViewSessions)
      .innerJoin(shops, eq(shops.id, adminViewSessions.shopId))
      .where(
        and(
          eq(adminViewSessions.adminUserId, scope.userId),
          eq(adminViewSessions.authSessionId, authSessionId),
          isNull(adminViewSessions.endedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  });
}

/**
 * Opens a view of `shopId` for the caller (start ends their older open view, `replaced`, in the same transaction)
 * and audits `view_as.start` (+ `view_as.end` for the replaced one); null for an unknown or archived shop. The guard refuses a shop member or a session
 * that isn't theirs; RLS refuses roles other than owner/support.
 */
export function openViewSession(
  scope: AdminScope,
  input: { shopId: ShopId; authSessionId: string },
): Promise<{ id: string; expiresAt: Date } | null> {
  // admin-scope: opens the caller's own view row; the shop read is an existence check (id, archived)
  return transaction(scope, async (tx) => {
    // An archived shop has no dashboard left to view; an unknown id is the same answer.
    const [shop] = await tx
      .select({ id: shops.id })
      .from(shops)
      .where(and(eq(shops.id, input.shopId), isNull(shops.archivedAt)))
      .limit(1);
    if (!shop) return null;
    const replaced = await tx
      .update(adminViewSessions)
      .set({ endedAt: sql`now()`, endReason: "replaced" })
      .where(
        and(eq(adminViewSessions.adminUserId, scope.userId), isNull(adminViewSessions.endedAt)),
      )
      .returning({ id: adminViewSessions.id, shopId: adminViewSessions.shopId });
    for (const r of replaced) {
      await audit(tx, {
        actor: scope,
        action: "view_as.end",
        entity: "shop",
        entityId: r.shopId,
        meta: { viewSessionId: r.id, reason: "replaced" },
      });
    }
    const [row] = await tx
      .insert(adminViewSessions)
      .values({
        adminUserId: scope.userId,
        shopId: input.shopId,
        authSessionId: input.authSessionId,
        // The guard sets both times from the database clock; these only satisfy the column types.
        expiresAt: sql`now() + interval '30 minutes'`,
      })
      .returning({ id: adminViewSessions.id, expiresAt: adminViewSessions.expiresAt });
    if (!row) throw new Error("view-as: insert returned no row");
    await audit(tx, {
      actor: scope,
      action: "view_as.start",
      entity: "shop",
      entityId: input.shopId,
      meta: { viewSessionId: row.id },
    });
    return row;
  });
}

/**
 * Ends the caller's open view (`exit`, or `expired` once its 30 minutes are over) and audits `view_as.end`.
 * Returns the shop it was of, or null when nothing was open (a second exit is a no-op).
 */
export function closeViewSession(
  scope: AdminScope,
  input: { viewSessionId?: string; reason: Extract<ViewAsEndReason, "exit" | "expired"> },
): Promise<{ shopId: string } | null> {
  // admin-scope: ends the caller's own view row only
  return transaction(scope, async (tx) => {
    const [row] = await tx
      .update(adminViewSessions)
      .set({ endedAt: sql`now()`, endReason: input.reason })
      .where(
        and(
          eq(adminViewSessions.adminUserId, scope.userId),
          isNull(adminViewSessions.endedAt),
          input.viewSessionId ? eq(adminViewSessions.id, input.viewSessionId) : undefined,
        ),
      )
      .returning({ id: adminViewSessions.id, shopId: adminViewSessions.shopId });
    if (!row) return null;
    await audit(tx, {
      actor: scope,
      action: "view_as.end",
      entity: "shop",
      entityId: row.shopId,
      meta: { viewSessionId: row.id, reason: input.reason },
    });
    return { shopId: row.shopId };
  });
}

/**
 * One `view_as.page` audit row [4], in its own committed transaction under the admin's own scope, before the page
 * reads anything (a failed write fails the page). `entity` names what the page shows (e.g. `customers`) [12].
 */
export function recordViewAsPageView(
  admin: AdminScope,
  view: ViewAsScope,
  page: { path: string; entity: string },
): Promise<void> {
  // admin-scope: an audit append under the admin's own role, never a read
  return transaction(admin, (tx) =>
    audit(tx, {
      actor: view,
      action: "view_as.page",
      entity: page.entity,
      entityId: view.shopId,
      meta: { viewas: true, viewSessionId: view.viewSessionId, path: page.path },
    }),
  );
}
