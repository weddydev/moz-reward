import "server-only";
import { eq } from "drizzle-orm";
import type { CustomerScope } from "@/server/authz/scope";
import { memberships, rewards, shops } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

/** What a reward or ingot share card is drawn from (P3-12): the reward and its shop's customer-facing name. */
export type OwnRewardCardSource = {
  kind: "main" | "milestone" | "game" | "other";
  label: string;
  ingotNumber: number;
  shopName: string;
};

/**
 * One of the caller's rewards (any of their memberships, a left shop's too: it is still theirs to share), or null
 * when it isn't theirs or doesn't exist. The filter is the scope's user; RLS `rewards_own_read` is the second wall.
 * Selects only what a card shows (no ids, codes or membership details).
 */
export async function readOwnRewardCardSource(
  scope: CustomerScope,
  rewardId: string,
): Promise<OwnRewardCardSource | null> {
  const [row] = await withScope(scope, (q) =>
    q
      .select({
        kind: rewards.kind,
        label: rewards.label,
        ingotNumber: rewards.ingotNumber,
        name: shops.name,
        tradingName: shops.tradingName,
      })
      .from(rewards)
      .innerJoin(memberships, eq(memberships.id, rewards.membershipId))
      .innerJoin(shops, eq(shops.id, rewards.shopId))
      .where(ownedBy(memberships.userId, scope, eq(rewards.id, rewardId)))
      .limit(1),
  );
  if (!row) return null;
  const { name, tradingName, ...rest } = row;
  return { ...rest, shopName: tradingName?.trim() ? tradingName : name };
}
