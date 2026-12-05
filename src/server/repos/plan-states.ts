import "server-only";
import { and, asc, eq, gt, inArray, type SQL, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { ReminderDays } from "@/lib/plan-state";
import type { ShopScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { planReminders, plans, shops, shopStaff } from "@/server/db/schema";
import { inShop, withScope } from "./_base";

/**
 * P2-10 plan states (PRODUCT §15): the daily plan job's reads and writes, as the system role (a cross-shop sweep,
 * ARCHITECTURE §6; pages by shop id, keyset, and locks the page it decides on), plus the team's read of its own
 * shop's plan gate.
 */

/** The states the plan's dates decide (the job never touches pending, suspended or closed). */
const DATED = ["active", "expiring", "grace", "restricted"] as const;
type DatedStatus = (typeof DATED)[number];

export const FIRST_SHOP_KEY = "00000000-0000-0000-0000-000000000000";

export type PlanCandidate = {
  shopId: string;
  /** For the landing cache drop after a transition commits (P1-02). */
  shopCode: string;
  status: DatedStatus;
  expiresOn: string;
  /** The UK day this expiry was set (activation or the last renewal; `plans.expiry_set_on`). */
  expirySetOn: string;
};

/**
 * The next page of shops in a dated state with a monthly plan that is near or past its expiry
 * (`expires_on ≤ horizon`) or whose stored state isn't `active` (a renewal to undo), after `afterId`, locked
 * (FOR UPDATE OF shops: an admin suspend on the same shop waits, and the job writes back what it decided on).
 * `onlyShopId` narrows it to one shop (the run a renewal queues). A shop already `restricted` whose expiry is before
 * `settledBefore` (today − the grace days) is left out (P2-16): its dates can't move it and no reminder is due, so a
 * growing tail of long-restricted shops can't take every page and starve the higher ids.
 */
export async function lockPlanCandidates(
  scope: SystemScope,
  tx: Transaction,
  v: {
    afterId: string;
    horizon: string;
    settledBefore: string;
    limit: number;
    onlyShopId?: string;
  },
): Promise<PlanCandidate[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({
          shopId: shops.id,
          shopCode: shops.shopCode,
          status: shops.status,
          expiresOn: plans.expiresOn,
          expirySetOn: plans.expirySetOn,
        })
        .from(shops)
        .innerJoin(plans, eq(plans.shopId, shops.id))
        .where(
          and(
            gt(shops.id, v.afterId as ShopId),
            v.onlyShopId ? eq(shops.id, v.onlyShopId as ShopId) : undefined,
            inArray(shops.status, [...DATED]),
            eq(plans.type, "monthly"),
            sql`(${plans.expiresOn} <= ${v.horizon}::date OR ${shops.status} <> 'active')`,
            sql`NOT (${shops.status} = 'restricted' AND ${plans.expiresOn} < ${v.settledBefore}::date)`,
          ),
        )
        .orderBy(asc(shops.id))
        .limit(v.limit)
        .for("update", { of: shops }),
    tx,
  );
  return rows.flatMap((r) =>
    r.expiresOn === null
      ? [] // the plans CHECK makes this impossible for a monthly plan
      : [
          {
            shopId: r.shopId,
            shopCode: r.shopCode,
            status: r.status as DatedStatus,
            expiresOn: r.expiresOn,
            expirySetOn: r.expirySetOn,
          },
        ],
  );
}

/** Moves one shop from `from` to `to` (compare-and-set on the locked row). True when it changed. */
export async function setPlanStatus(
  scope: SystemScope,
  tx: Transaction,
  v: { shopId: string; from: DatedStatus; to: DatedStatus },
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .update(shops)
        .set({ status: v.to, updatedAt: sql`now()` })
        .where(and(eq(shops.id, v.shopId as ShopId), eq(shops.status, v.from)))
        .returning({ id: shops.id }),
    tx,
  );
  return rows.length > 0;
}

/** The reminders already sent for each shop's current expiry. */
export async function sentPlanRemindersOf(
  scope: SystemScope,
  tx: Transaction,
  shops_: readonly { shopId: string; expiresOn: string }[],
): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  if (shops_.length === 0) return out;
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({
          shopId: planReminders.shopId,
          expiresOn: planReminders.expiresOn,
          daysBefore: planReminders.daysBefore,
        })
        .from(planReminders)
        .where(
          inArray(
            planReminders.shopId,
            shops_.map((s) => s.shopId),
          ),
        ),
    tx,
  );
  const current = new Map(shops_.map((s) => [s.shopId, s.expiresOn]));
  for (const r of rows) {
    if (current.get(r.shopId) !== r.expiresOn) continue; // an older expiry's reminders
    out.set(r.shopId, [...(out.get(r.shopId) ?? []), r.daysBefore]);
  }
  return out;
}

/** Records a reminder as sent; false when it already was (the caller then sends nothing). */
export async function recordPlanReminder(
  scope: SystemScope,
  tx: Transaction,
  v: { shopId: string; expiresOn: string; daysBefore: ReminderDays },
): Promise<boolean> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .insert(planReminders)
        .values(v)
        .onConflictDoNothing({
          target: [planReminders.shopId, planReminders.expiresOn, planReminders.daysBefore],
        })
        .returning({ shopId: planReminders.shopId }),
    tx,
  );
  return rows.length > 0;
}

/** A shop's active owners (the plan is theirs, PRODUCT §2), at most 100. */
export async function planOwnerIds(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
): Promise<string[]> {
  const rows = await withScope(
    scope,
    (q) =>
      q
        .select({ userId: shopStaff.userId })
        .from(shopStaff)
        .where(
          and(
            eq(shopStaff.shopId, shopId),
            eq(shopStaff.role, "owner"),
            eq(shopStaff.active, true),
          ),
        )
        .orderBy(asc(shopStaff.userId))
        .limit(100),
    tx,
  );
  return rows.map((r) => r.userId);
}

export type ShopPlanGate = {
  status: (typeof shops.$inferSelect)["status"];
  closedAt: Date | null;
  plan: { type: "monthly" | "lifetime"; expiresOn: string | null } | null;
};

/**
 * The caller's own shop's stored status, closing time and plan (P2-10 `assertPlanAllows` and the owner's banner),
 * under the team's RLS (`plans_team_read`). Null when the shop isn't visible to the scope.
 */
export function readShopPlanGate(scope: ShopScope, tx?: Transaction): Promise<ShopPlanGate | null> {
  return planGateWhere(scope, inShop(shops.id, scope), tx);
}

/** The same for one shop a job acts on (P3-06 marketing gate). */
export function shopPlanGate(
  scope: SystemScope,
  tx: Transaction,
  shopId: string,
): Promise<ShopPlanGate | null> {
  return planGateWhere(scope, eq(shops.id, shopId as ShopId), tx);
}

async function planGateWhere(
  scope: ShopScope | SystemScope,
  where: SQL | undefined,
  tx?: Transaction,
): Promise<ShopPlanGate | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          status: shops.status,
          closedAt: shops.closedAt,
          type: plans.type,
          expiresOn: plans.expiresOn,
        })
        .from(shops)
        .leftJoin(plans, eq(plans.shopId, shops.id))
        .where(where)
        .limit(1),
    tx,
  );
  if (!row) return null;
  return {
    status: row.status,
    closedAt: row.closedAt,
    plan: row.type === null ? null : { type: row.type, expiresOn: row.expiresOn },
  };
}
