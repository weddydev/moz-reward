import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { ShopStatus } from "@/lib/plan-state";
import type { CustomerScope } from "@/server/authz/scope";
import { memberships, shops } from "@/server/db/schema";
import { ownedBy, withScope } from "./_base";

export type GameShopRow = {
  shopId: string;
  name: string;
  logoUrl: string | null;
  status: ShopStatus;
};

/**
 * The shops a customer may pick in Stack the Gold (P4-06): their own current memberships (left ones excluded) with
 * each shop's public name, logo and stored status. Customer scope + RLS: only their own rows. The service filters
 * by the PRODUCT §15 matrix.
 */
export async function readOwnGameShops(scope: CustomerScope): Promise<GameShopRow[]> {
  const rows = await withScope(scope, (q) =>
    q
      .select({
        shopId: shops.id,
        name: shops.name,
        tradingName: shops.tradingName,
        logoUrl: shops.logoUrl,
        status: shops.status,
      })
      .from(memberships)
      .innerJoin(shops, eq(shops.id, memberships.shopId))
      .where(and(ownedBy(memberships.userId, scope), isNull(memberships.leftAt)))
      .orderBy(asc(shops.name)),
  );
  return rows.map((r) => ({
    shopId: r.shopId,
    name: r.tradingName ?? r.name,
    logoUrl: r.logoUrl,
    status: r.status,
  }));
}
