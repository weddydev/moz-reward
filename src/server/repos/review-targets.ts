import "server-only";
import { and, eq } from "drizzle-orm";
import type { CustomerScope } from "@/server/authz/scope";
import { offers } from "@/server/db/schema";
import { withScope } from "./_base";

/** W7 (C-327): whether an offer the caller can see belongs to `shopId`. Asked only for the Play review account. */
export async function isOfferOfShop(
  scope: CustomerScope,
  offerId: string,
  shopId: string,
): Promise<boolean> {
  const rows = await withScope(scope, (q) =>
    q
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.id, offerId), eq(offers.shopId, shopId)))
      .limit(1),
  );
  return rows.length > 0;
}
