import "server-only";
import { asc, eq } from "drizzle-orm";
import { recapShownMonths } from "@/lib/recap";
import { testOwnerDb as db } from "@/server/db/client";
import { memberships, monthlyRecaps, rewards } from "@/server/db/schema";

/**
 * P3-12 test hooks (APP_ENV=test). E2E has no worker and the web process no system pool (P0-20), so the recap a
 * `scheduled:monthly-recap` run would write is inserted as the job writes it; the job itself (numbers, idempotence,
 * push) is covered by tests/integration/monthly-recap.test.ts.
 */

export type SeedRecap = {
  userId: string;
  /** `YYYY-MM`; default: last UK month (the one Me shows first). */
  month?: string | undefined;
  visits: number;
  gold: number;
  ingots: number;
  favouriteShopName: string;
};

/** One recap row for the customer (as the job writes it); returns its month. */
export async function seedRecap(input: SeedRecap): Promise<string> {
  const month = input.month ?? recapShownMonths(new Date())[0];
  await db().insert(monthlyRecaps).values({
    userId: input.userId,
    month,
    visits: input.visits,
    gold: input.gold,
    ingots: input.ingots,
    favouriteShopName: input.favouriteShopName,
  });
  return month;
}

/** The customer's rewards (ids and kinds, oldest first): the subjects of their reward and ingot share cards. */
export async function userRewards(
  userId: string,
): Promise<{ id: string; kind: string; shopId: string }[]> {
  return db()
    .select({ id: rewards.id, kind: rewards.kind, shopId: rewards.shopId })
    .from(rewards)
    .innerJoin(memberships, eq(memberships.id, rewards.membershipId))
    .where(eq(memberships.userId, userId))
    .orderBy(asc(rewards.unlockedAt), asc(rewards.id));
}
