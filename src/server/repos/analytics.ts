import "server-only";
import { sql } from "drizzle-orm";
import type { MemberId } from "@/lib/brand";
import { type DailyCounts, EMPTY_DAY } from "@/lib/dashboard/analytics";
import { LONDON_TZ, londonMonthStart } from "@/lib/time";
import type { ShopReadScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { type Executor, transaction, withScope } from "./_base";
import { ISSUED_TYPES, readClaimDays } from "./dashboard";

/**
 * The shop Analytics page's reads (P2-07, PRODUCT §14). Every statement filters `shop_id = scope.shopId` and RLS
 * scopes the same tables again; the ledger reads ride `ledger_entries_shop_created_idx` (shop, created_at) and repeat
 * visitors come from a definer (0049) that probes `ledger_entries_membership_created_idx` once per member in the
 * period, never per visit (timings on the 50k seed: tests/scale/analytics.scale.test.ts). Days are UK days (`AT TIME ZONE` London).
 */

export type Range = { from: Date; to: Date };

export type AnalyticsRead = {
  /** Per UK date (YYYY-MM-DD); a day with nothing is absent. */
  daily: Map<string, DailyCounts>;
  /** Members (joined, not left) at `from`. */
  membersAtStart: number;
  /** The period's distinct visiting members and how many of them came back (see `repeatVisitors`). */
  range: { visitors: number; returning: number };
};

const ISSUED = sql.join(
  ISSUED_TYPES.map((t) => sql`${t}::ledger_type`),
  sql`, `,
);

const ukDay = (column: string): ReturnType<typeof sql.raw> =>
  sql.raw(`to_char(${column} AT TIME ZONE '${LONDON_TZ}', 'YYYY-MM-DD')`);

const rowsOf = <T>(res: Iterable<T>): T[] => [...res];

/** Visits, gold issued (earn + bonus − reversals) and rewards redeemed per UK day, from the ledger. */
async function ledgerDaily(
  q: Executor,
  scope: ShopReadScope,
  r: Range,
): Promise<{ day: string; visits: number; gold: number; redeemed: number }[]> {
  return rowsOf(
    await q.execute<{ day: string; visits: number; gold: number; redeemed: number }>(sql`
      SELECT ${ukDay("created_at")} AS day,
             count(*) FILTER (WHERE type = 'earn')::int AS visits,
             coalesce(sum(points) FILTER (WHERE type IN (${ISSUED})), 0)::int AS gold,
             count(*) FILTER (WHERE type = 'redeem')::int AS redeemed
        FROM ledger_entries
       WHERE shop_id = ${scope.shopId} AND created_at >= ${r.from.toISOString()}::timestamptz
         AND created_at < ${r.to.toISOString()}::timestamptz
         AND type IN (${ISSUED}, 'redeem'::ledger_type)
       GROUP BY 1`),
  );
}

/**
 * Repeat visitors per UK day and for the period (`day IS NULL`), from the `shop_repeat_visitors` definer (migration
 * 0049: the session's shop, live team role re-checked, counts only). A member is "returning" on a day when they had
 * visited before that day's last visit: an earn before the period, an earlier day in it, or two visits that day.
 * The period counts each member once: returning when they visited before it or more than once in it. A definer
 * because 90 days of a busy shop under the ledger's read policies cost ~150 ms on the 50k seed, ~60 ms without.
 */
async function repeatVisitors(
  q: Executor,
  r: Range,
): Promise<{ day: string | null; visitors: number; returning: number }[]> {
  return rowsOf(
    await q.execute<{ day: string | null; visitors: number; returning: number }>(sql`
      SELECT day, visitors, returning_visitors AS returning
        FROM public.shop_repeat_visitors(${r.from.toISOString()}::timestamptz, ${r.to.toISOString()}::timestamptz)`),
  );
}

/** Members at `from`, and joins and leaves per UK day in the period (members who left since still joined). */
async function memberCounts(
  q: Executor,
  scope: ShopReadScope,
  r: Range,
): Promise<{ kind: "start" | "join" | "leave"; day: string | null; n: number }[]> {
  const from = sql`${r.from.toISOString()}::timestamptz`;
  const to = sql`${r.to.toISOString()}::timestamptz`;
  return rowsOf(
    await q.execute<{ kind: "start" | "join" | "leave"; day: string | null; n: number }>(sql`
      SELECT 'start' AS kind, NULL AS day, count(*)::int AS n
        FROM memberships
       WHERE shop_id = ${scope.shopId} AND joined_at < ${from} AND (left_at IS NULL OR left_at >= ${from})
      UNION ALL
      SELECT 'join', ${ukDay("joined_at")}, count(*)::int
        FROM memberships
       WHERE shop_id = ${scope.shopId} AND joined_at >= ${from} AND joined_at < ${to}
       GROUP BY 2
      UNION ALL
      SELECT 'leave', ${ukDay("left_at")}, count(*)::int
        FROM memberships
       WHERE shop_id = ${scope.shopId} AND left_at >= ${from} AND left_at < ${to}
       GROUP BY 2`),
  );
}

/** Everything the page's charts and the CSV need for `[from, to)`, read in one scoped transaction. */
export async function readAnalytics(scope: ShopReadScope, range: Range): Promise<AnalyticsRead> {
  return transaction(scope, async (tx) => {
    const ledger = await ledgerDaily(tx, scope, range);
    const repeat = await repeatVisitors(tx, range);
    const members = await memberCounts(tx, scope, range);
    const claims = await readClaimDays(scope, range, tx);

    const daily = new Map<string, DailyCounts>();
    const at = (day: string): DailyCounts => {
      let row = daily.get(day);
      if (!row) {
        row = { ...EMPTY_DAY };
        daily.set(day, row);
      }
      return row;
    };
    for (const r of ledger) {
      Object.assign(at(r.day), { visits: r.visits, gold: r.gold, redeemed: r.redeemed });
    }
    let period = { visitors: 0, returning: 0 };
    for (const r of repeat) {
      if (r.day === null) period = { visitors: r.visitors, returning: r.returning };
      else Object.assign(at(r.day), { visitors: r.visitors, returning: r.returning });
    }
    for (const r of claims) at(r.date).claims = r.claims;
    let membersAtStart = 0;
    for (const r of members) {
      if (r.kind === "start") membersAtStart = r.n;
      else if (r.day !== null) at(r.day)[r.kind === "join" ? "joins" : "leaves"] = r.n;
    }
    return { daily, membersAtStart, range: period };
  });
}

/** One row of the owner's top customers table. An erased member has no name and no member ID. */
export type TopCustomer = {
  membershipId: string;
  name: string | null;
  memberId: MemberId | null;
  erased: boolean;
  left: boolean;
  visits: number;
  gold: number;
};

/** How many members the top customers table shows. */
export const TOP_CUSTOMERS = 10;

/**
 * The period's most frequent visitors (visits, then gold issued to them, then id for a stable order), with their
 * names from the Customers directory definer (migration 0040: it re-checks the live team role). Personal data:
 * the service only calls this for the shop's owner (P2-07, server check).
 */
export async function readTopCustomers(
  scope: ShopReadScope,
  range: Range,
  tx?: Transaction,
): Promise<TopCustomer[]> {
  return withScope(
    scope,
    async (q) => {
      const ranked = rowsOf(
        await q.execute<{ membership_id: string; visits: number; gold: number }>(sql`
          SELECT membership_id,
                 count(*) FILTER (WHERE type = 'earn')::int AS visits,
                 coalesce(sum(points), 0)::int AS gold
            FROM ledger_entries
           WHERE shop_id = ${scope.shopId} AND created_at >= ${range.from.toISOString()}::timestamptz
             AND created_at < ${range.to.toISOString()}::timestamptz AND type IN (${ISSUED})
           GROUP BY membership_id
          HAVING count(*) FILTER (WHERE type = 'earn') > 0
           ORDER BY visits DESC, gold DESC, membership_id
           LIMIT ${TOP_CUSTOMERS}`),
      );
      if (ranked.length === 0) return [];
      const now = new Date();
      const people = rowsOf(
        await q.execute<{
          membership_id: string;
          full_name: string | null;
          member_id: string | null;
          erased: boolean;
          left_at: string | Date | null;
        }>(sql`
          SELECT membership_id, full_name, member_id, erased, left_at
            FROM public.shop_customer_directory(
              ${now.toISOString()}::timestamptz, ${londonMonthStart(now).toISOString()}::timestamptz,
              'all', 'recent', NULL, NULL, ${sql.param(ranked.map((r) => r.membership_id))}::uuid[],
              NULL, NULL, ${TOP_CUSTOMERS})`),
      );
      const byId = new Map(people.map((p) => [p.membership_id, p]));
      return ranked.map((r) => {
        const p = byId.get(r.membership_id);
        return {
          membershipId: r.membership_id,
          name: p?.full_name ?? null,
          memberId: (p?.member_id ?? null) as MemberId | null,
          erased: p?.erased ?? true,
          left: p?.left_at != null,
          visits: r.visits,
          gold: r.gold,
        };
      });
    },
    tx,
  );
}
