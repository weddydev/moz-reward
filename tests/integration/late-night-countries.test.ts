import { describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { mintCustomerScope, mintShopScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { pointRequests } from "@/server/db/schema";
import { ledgerEntries } from "@/server/db/schema/ledger";
import { transaction } from "@/server/repos/_base";
import { readAnalytics } from "@/server/repos/analytics";
import { DAILY_CAP_MESSAGE, requestPoints } from "@/server/services/point-requests";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * IC-7: a Saudi shop open past 02:00. Background rules keep the UK day (T-31), so the shop's day turns at 02:00 in
 * Riyadh in the British summer and at 03:00 in winter. This holds what docs/plans/countries.md says about it; it is
 * no wish: whoever moves these rules to the shop's own clock changes both.
 */
const NIGHTS = [
  // Riyadh is UTC+3 all year: 01:50 there is 22:50 UTC the evening before.
  { season: "summer", before: "2026-07-14T22:50:00Z", after: "2026-07-14T23:10:00Z", turns: true },
  { season: "winter", before: "2026-01-14T22:50:00Z", after: "2026-01-14T23:10:00Z", turns: false },
] as const;

async function saudiShop() {
  const shop = await makeShop({ country: "SA", status: "active" });
  await makeProgramme(shop.id);
  const [owner, user] = await Promise.all([makeUser(), makeUser()]);
  await makeStaff(shop.id, owner.id, "owner");
  const m = await makeMembership(user.id, shop.id, { joinedAt: new Date("2026-01-02T00:00:00Z") });
  return {
    shopId: shop.id,
    membershipId: m.id,
    userId: user.id,
    owner: mintShopScope({ userId: owner.id, shopId: shop.id, role: "owner" }),
    customer: mintCustomerScope({ userId: user.id }),
  };
}

describe("[IC-7] a Saudi shop at 01:50 and 02:10 in the night", () => {
  it.each(NIGHTS)(
    "[IC-7] $season: five requests by 01:50 are the day's limit; at 02:10 a new day has begun: $turns",
    async ({ before, after, turns }) => {
      const s = await saudiShop();
      const at = new Date(before);
      await db()
        .insert(pointRequests)
        .values(
          Array.from({ length: 5 }, (_, i) => ({
            membershipId: s.membershipId,
            userId: s.userId,
            shopId: s.shopId,
            idempotencyKey: newId(),
            status: "rejected" as const,
            rejectReason: "other" as const,
            requestedAt: new Date(at.getTime() - (i + 1) * 60_000),
            decidedAt: at,
          })),
        );
      const ask = (now: Date) =>
        transaction(s.customer, (tx) =>
          requestPoints(
            s.customer,
            { shopId: s.shopId, idempotencyKey: newId(), clientRequestedAt: null },
            tx,
            now,
          ),
        );
      const limit = { code: "LIMIT_REACHED", message: DAILY_CAP_MESSAGE };
      await expect(ask(at)).rejects.toMatchObject(limit);
      if (turns) await expect(ask(new Date(after))).resolves.toMatchObject({ outcome: "created" });
      else await expect(ask(new Date(after))).rejects.toMatchObject(limit);
    },
  );

  it.each(NIGHTS)(
    "[IC-7] $season: a visit at 01:50 and a reward at 02:10 both count, on UK dates (two days: $turns)",
    async ({ before, after, turns }) => {
      const s = await saudiShop();
      await db()
        .insert(ledgerEntries)
        .values(
          (
            [
              ["earn", 100, before],
              ["redeem", 0, after],
            ] as const
          ).map(([type, points, createdAt]) => ({
            membershipId: s.membershipId,
            shopId: s.shopId,
            type,
            points,
            idempotencyKey: `${newId()}:${type}`,
            createdAt: new Date(createdAt),
          })),
        );
      const evening = before.slice(0, 10);
      const next = `${evening.slice(0, 8)}15`;
      const { daily } = await readAnalytics(s.owner, {
        from: new Date(Date.parse(before) - 86_400_000),
        to: new Date(Date.parse(after) + 86_400_000),
      });
      expect(daily.get(evening)).toMatchObject({ visits: 1, gold: 100, redeemed: turns ? 0 : 1 });
      expect(daily.get(next)?.redeemed ?? 0).toBe(turns ? 1 : 0);
    },
  );
});
