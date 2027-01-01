import "server-only";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { newId } from "@/lib/id";
import type { Recap, RecapMonth, RecapShopRow } from "@/lib/recap";
import { REVIEW_USER_ID } from "@/server/auth/review-account";
import type { CustomerScope, SystemScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { monthlyRecaps } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";
import { memberAcceptsMarketing } from "./marketing";

/**
 * The monthly recap's reads and writes (P3-12; rules `src/lib/recap.ts`; migration 0109). The job's (moz_worker, a
 * system scope): a recap spans every shop the customer visited, so no shop or customer scope could read its inputs.
 * The customer reads only their own finished recaps (`readOwn*`, at the end).
 * The numbers follow the Overview's definitions (P2-07): a visit is an `earn` ledger row; gold earned is the net of
 * `earn`, `bonus_*` and `reversal` rows; an ingot is a `main` reward unlocked. Every statement takes ids and instants
 * from the job, never from a request.
 */

/** Ledger types counted as gold earned (expiry, redeem and adjustment are not "earned"; DECISIONS 7 Dec "P3-12"). */
const EARNED_TYPES = sql`('earn', 'bonus_streak', 'bonus_referral', 'bonus_game', 'reversal')`;

/** The name a recap keeps for a shop: the one customers see (trading name, else the legal name), ≤ 120 characters. */
const SHOP_NAME = sql`left(coalesce(nullif(btrim(s.trading_name), ''), nullif(btrim(s.name), ''), 'Your shop'), 120)`;

/**
 * Customers with at least one visit in the month who have no recap for it yet, by user id. Read once per run (ids
 * only: 100,000 customers are ~4 MB), so the month's ledger is scanned once; a re-run or a resumed run skips those
 * already done. An erased or blocked customer is never picked (P3-D close security L6).
 */
export async function recapCandidates(
  scope: SystemScope,
  month: RecapMonth,
  only?: readonly string[],
): Promise<string[]> {
  const rows = await withScope(scope, (q) =>
    q.execute<{ user_id: string }>(sql`
      SELECT DISTINCT m.user_id
        FROM ledger_entries l
        JOIN memberships m ON m.id = l.membership_id
        JOIN customer_profiles p ON p.user_id = m.user_id AND p.erased_at IS NULL
        JOIN users u ON u.id = m.user_id AND u.blocked_at IS NULL
       WHERE l.type = 'earn'
         AND l.created_at >= ${month.from.toISOString()}::timestamptz
         AND l.created_at < ${month.to.toISOString()}::timestamptz
         AND m.user_id <> ${REVIEW_USER_ID}::uuid
         ${only ? sql`AND m.user_id = ANY (${sql.param(only)}::uuid[])` : sql``}
         AND NOT EXISTS (SELECT 1 FROM monthly_recaps r WHERE r.user_id = m.user_id AND r.month = ${month.month})
       ORDER BY m.user_id`),
  );
  return [...rows].map((r) => r.user_id);
}

/** Per customer and shop: the month's visits, net gold and ingots (one row per membership with any of them). */
export async function recapShopRows(
  scope: SystemScope,
  tx: Transaction,
  month: RecapMonth,
  userIds: readonly string[],
): Promise<Map<string, RecapShopRow[]>> {
  const from = sql`${month.from.toISOString()}::timestamptz`;
  const to = sql`${month.to.toISOString()}::timestamptz`;
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{
        user_id: string;
        shop_id: string;
        shop_name: string;
        visits: number;
        gold: number;
        ingots: number;
      }>(sql`
        WITH mem AS MATERIALIZED (
          SELECT m.id, m.user_id, m.shop_id FROM memberships m WHERE m.user_id = ANY (${sql.param(userIds)}::uuid[])
        ), led AS (
          SELECT mem.id,
                 count(*) FILTER (WHERE l.type = 'earn')::int AS visits,
                 coalesce(sum(l.points) FILTER (WHERE l.type IN ${EARNED_TYPES}), 0)::int AS gold
            FROM mem JOIN ledger_entries l ON l.membership_id = mem.id
           WHERE l.created_at >= ${from} AND l.created_at < ${to}
           GROUP BY mem.id
        ), ing AS (
          SELECT mem.id, count(*)::int AS ingots
            FROM mem JOIN rewards r ON r.membership_id = mem.id
           WHERE r.kind = 'main' AND r.unlocked_at >= ${from} AND r.unlocked_at < ${to}
           GROUP BY mem.id
        )
        SELECT mem.user_id, mem.shop_id, ${SHOP_NAME} AS shop_name,
               coalesce(led.visits, 0) AS visits, coalesce(led.gold, 0) AS gold, coalesce(ing.ingots, 0) AS ingots
          FROM mem
          JOIN shops s ON s.id = mem.shop_id
          LEFT JOIN led ON led.id = mem.id
          LEFT JOIN ing ON ing.id = mem.id
         WHERE led.id IS NOT NULL OR ing.id IS NOT NULL
         ORDER BY mem.user_id, mem.shop_id`),
    tx,
  );
  const byUser = new Map<string, RecapShopRow[]>();
  for (const r of rows) {
    const list = byUser.get(r.user_id) ?? [];
    list.push({
      shopId: r.shop_id,
      shopName: r.shop_name,
      visits: r.visits,
      gold: r.gold,
      ingots: r.ingots,
    });
    byUser.set(r.user_id, list);
  }
  return byUser;
}

/**
 * Writes the recaps, once per customer and month (`ON CONFLICT DO NOTHING`: a re-run, or a run racing another, adds
 * none). Re-checks erasure and blocks in the INSERT … SELECT, so a customer erased or blocked after
 * `recapCandidates` read them gets none (P3-D close review L9). Returns the customers whose recap this call inserted: only they get a push.
 */
export async function insertRecaps(
  scope: SystemScope,
  tx: Transaction,
  recaps: readonly (Recap & { userId: string })[],
): Promise<Set<string>> {
  if (recaps.length === 0) return new Set();
  const [first] = recaps;
  if (!first || recaps.some((r) => r.month !== first.month))
    throw new Error("insertRecaps: one month per call");
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string }>(sql`
        INSERT INTO monthly_recaps
          (id, user_id, month, visits, gold, ingots, favourite_shop_id, favourite_shop_name)
        SELECT r.id, r.user_id, ${first.month}, r.visits, r.gold, r.ingots, r.shop_id, r.shop_name
          FROM unnest(${sql.param(recaps.map(() => newId()))}::uuid[],
                      ${sql.param(recaps.map((r) => r.userId))}::uuid[],
                      ${sql.param(recaps.map((r) => r.visits))}::int[],
                      ${sql.param(recaps.map((r) => r.gold))}::int[],
                      ${sql.param(recaps.map((r) => r.ingots))}::int[],
                      ${sql.param(recaps.map((r) => r.favouriteShopId))}::uuid[],
                      ${sql.param(recaps.map((r) => r.favouriteShopName))}::text[])
            AS r(id, user_id, visits, gold, ingots, shop_id, shop_name)
         WHERE EXISTS (SELECT 1 FROM customer_profiles p WHERE p.user_id = r.user_id AND p.erased_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id AND u.blocked_at IS NOT NULL)
        ON CONFLICT (user_id, month) DO NOTHING
        RETURNING user_id`),
    tx,
  );
  return new Set([...rows].map((r) => r.user_id));
}

/**
 * Which of `userIds`' memberships at `shopIds` accept a "rewards" marketing notice now (current, opted in, not muted,
 * category on; the consent predicate every marketing sender uses). `notifyMarketing` checks the same again, with the
 * shop's plan, when it writes.
 */
export async function recapPushShops(
  scope: SystemScope,
  tx: Transaction,
  userIds: readonly string[],
  shopIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0 || shopIds.length === 0) return new Set();
  const rows = await withScope(
    scope,
    (q) =>
      q.execute<{ user_id: string; shop_id: string }>(sql`
        SELECT m.user_id, m.shop_id FROM memberships m
         WHERE m.user_id = ANY (${sql.param(userIds)}::uuid[])
           AND m.shop_id = ANY (${sql.param(shopIds)}::uuid[])
           AND ${memberAcceptsMarketing(false, "rewards")}`),
    tx,
  );
  return new Set([...rows].map((r) => pushKey(r.user_id, r.shop_id)));
}

export const pushKey = (userId: string, shopId: string): string => `${userId}:${shopId}`;

/** A recap as the customer sees it (Me, the recap share card). */
export type OwnRecap = {
  month: string;
  visits: number;
  gold: number;
  ingots: number;
  favouriteShopName: string;
};

const ownRecapColumns = {
  month: monthlyRecaps.month,
  visits: monthlyRecaps.visits,
  gold: monthlyRecaps.gold,
  ingots: monthlyRecaps.ingots,
  favouriteShopName: monthlyRecaps.favouriteShopName,
};

/**
 * The caller's newest recap among `months` (Me shows last month's, else the month before's: `recapShownMonths`),
 * or null. Own rows only: the filter is the scope's user, and RLS `monthly_recaps_own_read` is the second wall.
 */
export async function readOwnLatestRecap(
  scope: CustomerScope,
  months: readonly string[],
): Promise<OwnRecap | null> {
  if (months.length === 0) return null;
  const [row] = await withScope(scope, (q) =>
    q
      .select(ownRecapColumns)
      .from(monthlyRecaps)
      .where(ownedBy(monthlyRecaps.userId, scope, inArray(monthlyRecaps.month, [...months])))
      .orderBy(desc(monthlyRecaps.month))
      .limit(1),
  );
  return row ?? null;
}

/** The caller's recap for one month (the recap share card), or null: not theirs, or none that month. */
export async function readOwnRecap(scope: CustomerScope, month: string): Promise<OwnRecap | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select(ownRecapColumns)
      .from(monthlyRecaps)
      .where(ownedBy(monthlyRecaps.userId, scope, eq(monthlyRecaps.month, month)))
      .limit(1),
  );
  return row ?? null;
}
