import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { ledgerEntries, rewards } from "@/server/db/schema";
import { ownUnredeemedRewards } from "@/server/repos/account-deletion";
import { readOwnMeStats } from "@/server/repos/me-stats";
import {
  makeCustomerProfile,
  makeMembership,
  makeShop,
  makeUser,
} from "@/server/testing/factories";

/**
 * P5-01 step D (DESIGN §15 screen 12; plan §5, §10 "Step D owes"): Me's stats (shops, gold across shops, rewards
 * redeemed) and the deletion confirm's "unredeemed rewards per shop" (brief: "the confirm step names the customer's
 * unredeemed rewards (count per shop) before they agree"). Both read only the caller's own rows (RLS: memberships_own,
 * ledger_entries_own_read, rewards_own_read); a left membership is not a current shop.
 */
const DAY = 86_400_000;

async function gold(
  membershipId: string,
  shopId: string,
  points: number,
  type: "earn" | "reversal" = "earn",
) {
  await db()
    .insert(ledgerEntries)
    .values({ membershipId, shopId, type, points, idempotencyKey: `${newId()}:${type}` });
}

async function reward(
  membershipId: string,
  shopId: string,
  ingotNumber: number,
  /** `old`: unlocked years ago, so the guard (0108 `reward_expires_at`) dates its expiry in the past. */
  over: { redeemedAt?: Date; old?: boolean } = {},
) {
  await db()
    .insert(rewards)
    .values({
      membershipId,
      shopId,
      kind: "main",
      label: "Free coffee",
      ingotNumber,
      rewardsVersion: 1,
      unlockedAt: new Date(Date.now() - (over.old ? 3 * 365 : 10) * DAY),
      redeemedAt: over.redeemedAt ?? null,
    });
}

async function customer() {
  const user = await makeUser({ password: null });
  await makeCustomerProfile(user.id);
  return { user, scope: mintCustomerScope({ userId: user.id }) };
}

describe("[P5-01] Me stats and the deletion confirm's unredeemed rewards", () => {
  it("[P5-01] a customer with no memberships has zero stats and no unredeemed rewards", async () => {
    const { scope } = await customer();
    await expect(readOwnMeStats(scope)).resolves.toEqual({ shops: 0, gold: 0, rewardsRedeemed: 0 });
    await expect(ownUnredeemedRewards(scope)).resolves.toEqual([]);
  });

  it("[P5-01] counts current shops, net gold and redeemed rewards across shops, own rows only", async () => {
    const { user, scope } = await customer();
    const [a, b, left] = [await makeShop(), await makeShop(), await makeShop()];
    const ma = await makeMembership(user.id, a.id);
    const mb = await makeMembership(user.id, b.id);
    const ml = await makeMembership(user.id, left.id, { leftAt: new Date() });
    await gold(ma.id, a.id, 30);
    await gold(ma.id, a.id, -10, "reversal");
    await gold(mb.id, b.id, 25);
    await gold(ml.id, left.id, 99);
    await reward(ma.id, a.id, 1, { redeemedAt: new Date(Date.now() - DAY) });
    await reward(mb.id, b.id, 1, { redeemedAt: new Date(Date.now() - DAY) });
    await reward(mb.id, b.id, 2);

    // Someone else's gold and rewards at the same shop never count.
    const other = await customer();
    const mo = await makeMembership(other.user.id, a.id);
    await gold(mo.id, a.id, 500);
    await reward(mo.id, a.id, 1, { redeemedAt: new Date(Date.now() - DAY) });

    await expect(readOwnMeStats(scope)).resolves.toEqual({
      shops: 2,
      gold: 45,
      rewardsRedeemed: 2,
    });
  });

  it("[P5-01] names each shop's unredeemed, unexpired rewards; redeemed, expired and other people's are left out", async () => {
    const { user, scope } = await customer();
    const cafe = await makeShop({ name: "Bean There" });
    const deli = await makeShop({ name: "Ace Deli" });
    const none = await makeShop({ name: "Zed's" });
    const mc = await makeMembership(user.id, cafe.id);
    const md = await makeMembership(user.id, deli.id);
    const mn = await makeMembership(user.id, none.id);
    await reward(mc.id, cafe.id, 1);
    await reward(mc.id, cafe.id, 2);
    await reward(mc.id, cafe.id, 3, { redeemedAt: new Date(Date.now() - DAY) });
    await reward(md.id, deli.id, 1);
    await reward(md.id, deli.id, 2, { old: true });
    await reward(mn.id, none.id, 1, { redeemedAt: new Date(Date.now() - DAY) });

    const other = await customer();
    const mo = await makeMembership(other.user.id, cafe.id);
    await reward(mo.id, cafe.id, 1);

    await expect(ownUnredeemedRewards(scope)).resolves.toEqual([
      { shopName: "Ace Deli", count: 1 },
      { shopName: "Bean There", count: 2 },
    ]);
  });
});
