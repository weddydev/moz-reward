import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { ProgrammeVersion } from "@/lib/loyalty/programme";
import type { CustomerScope } from "@/server/authz/scope";
import { loyaltyPrograms, memberships, shops } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";
import { toVersion } from "./loyalty";

export type OwnVault = {
  shopId: string;
  name: string;
  logoUrl: string | null;
  /** The shop's public code (`/s/<code>`; P1-15's Share link). */
  shopCode: string;
  /** DI-03: the shop's country code (its money is in that currency). */
  country: string;
  joinedAt: Date;
  progressGold: number;
  ingotsCompleted: number;
  /** When the current ingot started (null = at `joinedAt`, C-60). */
  ingotStartedAt: Date | null;
  /** The highest tier reached (never lowered, C-66). */
  tier: (typeof memberships.$inferSelect)["tier"];
  streakWeeks: number;
  /** Monday (London) of the streak's last week; null before the first approved visit. */
  streakLastWeekStart: string | null;
  /** Gold reversed beyond the progress there was (P1-12); future earns pay it off first. */
  goldShortfall: number;
  /** Every programme version of the shop, oldest first. */
  versions: ProgrammeVersion[];
};

/**
 * The customer's own Gold Vault at one shop (P1-08, `/vault/[shopId]`): their current membership's counters
 * (with the stored tier and streak the approvals write, P1-12),
 * the shop's public identity and its programme versions, in one scoped transaction. Null when the caller
 * isn't a current member (never joined, left, or no such shop), so the page answers the same 404 for all of
 * them. RLS is the second wall: memberships_own, shops_public and loyalty_programs_member_read.
 */
export async function readOwnVault(scope: CustomerScope, shopId: string): Promise<OwnVault | null> {
  return withScope(scope, async (q) => {
    const [row] = await q
      .select({
        shopId: shops.id,
        name: shops.name,
        tradingName: shops.tradingName,
        logoUrl: shops.logoUrl,
        shopCode: shops.shopCode,
        country: shops.country,
        joinedAt: memberships.joinedAt,
        progressGold: memberships.progressGold,
        ingotsCompleted: memberships.ingotsCompleted,
        ingotStartedAt: memberships.ingotStartedAt,
        tier: memberships.tier,
        streakWeeks: memberships.streakWeeks,
        streakLastWeekStart: memberships.streakLastWeekStart,
        goldShortfall: memberships.goldShortfall,
      })
      .from(memberships)
      .innerJoin(shops, eq(shops.id, memberships.shopId))
      .where(
        and(
          ownedBy(memberships.userId, scope),
          eq(memberships.shopId, shopId),
          isNull(memberships.leftAt),
        ),
      )
      .limit(1);
    if (!row) return null;
    const versions = await q
      .select()
      .from(loyaltyPrograms)
      .where(eq(loyaltyPrograms.shopId, row.shopId))
      .orderBy(asc(loyaltyPrograms.version));
    const { tradingName, ...rest } = row;
    return { ...rest, name: tradingName ?? row.name, versions: versions.map(toVersion) };
  });
}
