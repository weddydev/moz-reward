import "server-only";
import { and, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { CustomerScope } from "@/server/authz/scope";
import { ledgerEntries, memberships, rewards } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

export type MeStats = {
  /** Current memberships (a left one isn't counted). */
  shops: number;
  /** Net gold across those memberships' ledgers (every entry, reversals and expiries included; never below 0). */
  gold: number;
  /** Rewards redeemed across those memberships. */
  rewardsRedeemed: number;
};

/**
 * Me's stats row (P5-01, DESIGN §15 screen 12): three aggregates over the caller's own current memberships, in one
 * scoped transaction. RLS (memberships_own, ledger_entries_own_read, rewards_own_read) is the second wall behind the
 * `ownedBy` filter.
 */
export async function readOwnMeStats(scope: CustomerScope): Promise<MeStats> {
  return withScope(scope, async (q) => {
    const own = await q
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(ownedBy(memberships.userId, scope), isNull(memberships.leftAt)));
    if (own.length === 0) return { shops: 0, gold: 0, rewardsRedeemed: 0 };
    const ids = own.map((m) => m.id);
    const [[ledger], [redeemed]] = await Promise.all([
      q
        .select({ gold: sql<number>`coalesce(sum(${ledgerEntries.points}), 0)`.mapWith(Number) })
        .from(ledgerEntries)
        .where(inArray(ledgerEntries.membershipId, ids)),
      q
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(rewards)
        .where(and(inArray(rewards.membershipId, ids), isNotNull(rewards.redeemedAt))),
    ]);
    return {
      shops: own.length,
      gold: Math.max(0, ledger?.gold ?? 0),
      rewardsRedeemed: redeemed?.n ?? 0,
    };
  });
}
