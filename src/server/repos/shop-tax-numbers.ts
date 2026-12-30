import "server-only";
import { eq, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import type { CountryCode } from "@/lib/countries";
import type { AdminScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { shops, shopTaxNumbers } from "@/server/db/schema";
import { withScope } from "./_base";

/**
 * A shop's tax number outside the UK (IC-5, H3), in its own table: RLS (0165) lets the shop's owner and admin
 * owner/finance alone reach it, and refuses a UK shop. Called by `services/shop-tax-number.ts` and the activation,
 * which authorise and audit. The insert is raw SQL naming only the granted columns (KI-78).
 */

/** admin-scope: one named shop's country, tax number and whether it is archived (an owner's `shopId` is their own; the service checks it). */
export async function readShopTax(
  scope: ShopScope | AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<{ country: CountryCode; taxNumber: string | null; archived: boolean } | null> {
  const [row] = await withScope(
    scope,
    (q) =>
      q
        .select({
          country: shops.country,
          taxNumber: shopTaxNumbers.taxNumber,
          archived: sql<boolean>`${shops.archivedAt} IS NOT NULL`,
        })
        .from(shops)
        .leftJoin(shopTaxNumbers, eq(shopTaxNumbers.shopId, shops.id))
        .where(eq(shops.id, shopId as ShopId))
        .limit(1),
    tx,
  );
  return row ?? null;
}

/** admin-scope: sets or replaces one named shop's tax number (already in its stored form). */
export async function setShopTaxNumber(
  scope: ShopScope | AdminScope,
  tx: Transaction,
  v: { shopId: string; taxNumber: string },
): Promise<void> {
  await withScope(
    scope,
    (q) =>
      q.execute(sql`
        INSERT INTO shop_tax_numbers (shop_id, tax_number) VALUES (${v.shopId}, ${v.taxNumber})
        ON CONFLICT (shop_id) DO UPDATE SET tax_number = EXCLUDED.tax_number`),
    tx,
  );
}

/** admin-scope: removes one named shop's tax number; false when it had none. */
export async function clearShopTaxNumber(
  scope: ShopScope | AdminScope,
  tx: Transaction,
  shopId: string,
): Promise<boolean> {
  const gone = await withScope(
    scope,
    (q) =>
      q
        .delete(shopTaxNumbers)
        .where(eq(shopTaxNumbers.shopId, shopId as ShopId))
        .returning({ shopId: shopTaxNumbers.shopId }),
    tx,
  );
  return gone.length > 0;
}
