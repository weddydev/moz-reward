import "server-only";
import { sql } from "drizzle-orm";
import { testOwnerDb as db } from "@/server/db/client";
import {
  featureFlags,
  gamePlatformSettings,
  gameRewardSettings,
  gameSessions,
} from "@/server/db/schema";
import { makeCustomerProfile, makeMembership, makeUser } from "./factories";

/**
 * P4-07 test hooks (APP_ENV=test): a shop's Stack the Gold reward settings as the owner's save stores them, and
 * another player's scored game this week on a shop's board (E2E has no second browser per player). Written as the
 * table owner: the session guard still sets the UK day and week from `started_at` (now).
 */

/**
 * The shop's settings, plus what `db:seed` gives every other environment (the E2E database is migrated, not
 * seeded): the `game_rewards` kill switch on and the platform's settings row.
 */
export async function setGameRewards(
  shopId: string,
  s: { enabled: boolean; threshold: number; bonusGold: number },
): Promise<void> {
  await db()
    .insert(featureFlags)
    .values({ key: "game_rewards", enabled: true })
    .onConflictDoUpdate({ target: featureFlags.key, set: { enabled: true } });
  await db().insert(gamePlatformSettings).values({ id: true }).onConflictDoNothing();
  await db()
    .insert(gameRewardSettings)
    .values({ shopId, ...s })
    .onConflictDoUpdate({ target: gameRewardSettings.shopId, set: s });
}

/** A new customer of the shop with a scored game this week; on the board only when `optIn`. */
export async function seedBoardPlayer(
  shopId: string,
  p: { fullName: string; adult: boolean; optIn: boolean; score: number },
): Promise<{ userId: string }> {
  const user = await makeUser({ name: p.fullName });
  await makeCustomerProfile(user.id, {
    fullName: p.fullName,
    isAdultConfirmed: p.adult,
    ...(p.adult ? { adultConfirmedAt: new Date() } : {}),
  });
  const membership = await makeMembership(user.id, shopId);
  await db().execute(sql`
    INSERT INTO game_profiles (user_id, board_opt_in) VALUES (${user.id}::uuid, ${p.optIn})`);
  await db()
    .insert(gameSessions)
    .values({
      userId: user.id,
      shopId,
      membershipId: membership.id,
      ukDay: "2000-01-01",
      weekStart: "2000-01-01",
      status: "scored",
      submittedAt: new Date(),
      score: p.score,
      gameMs: p.score * 400 + 400,
      drops: [400],
      perfects: 0,
      payloadHash: Buffer.alloc(32, 1),
    });
  return { userId: user.id };
}
