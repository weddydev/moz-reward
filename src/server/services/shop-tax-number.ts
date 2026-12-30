import "server-only";
import { TAX_NUMBER, UK_TAX_NUMBER_MESSAGE } from "@/lib/billing";
import type { AdminScope, ShopScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { adminRead, transaction } from "@/server/repos/_base";
import { lockSettingsShop } from "@/server/repos/shop-settings";
import { clearShopTaxNumber, readShopTax, setShopTaxNumber } from "@/server/repos/shop-tax-numbers";
import { audit } from "./audit";
import { assertPlanAllows } from "./plan-guard";

/**
 * The tax number (VAT, GST or NTN) of a shop outside the UK (IC-5, docs/plans/countries.md release 2, H3): for its
 * invoices alone. Its owner and admin owner/finance read and write it, nobody else: a sole trader's number can be a
 * personal ID. So it is never in `shops`, on a receipt, in an audit row or in a message.
 */

type Caller = ShopScope | AdminScope;

/** The shop's own owner, or an admin owner/finance (the RLS policies of 0165 say the same). */
function authorise(scope: Caller, shopId: string): void {
  if (scope.kind === "admin") {
    if (scope.role !== "owner" && scope.role !== "finance") throw new AppError("FORBIDDEN");
    return;
  }
  // Said by kind too, for a caller the types didn't stop (a customer, an admin viewing as the shop).
  if ((scope.kind as string) !== "shop" || scope.role !== "owner") throw new AppError("FORBIDDEN");
  if (scope.shopId !== shopId) throw new AppError("NOT_FOUND");
}

const invalid = (message: string): AppError =>
  new AppError("VALIDATION", message, { taxNumber: [message] });

/** Refuses a number for a UK shop, in words (the trigger of 0165 is the wall). */
export function assertTaxNumberAllowed(country: string): void {
  if (country === "GB") throw invalid(UK_TAX_NUMBER_MESSAGE);
}

/** The audit line says that a number was set or cleared, never which. */
export async function auditTaxNumber(
  tx: Transaction,
  actor: Caller,
  v: { shopId: string; set: boolean; ip: string },
): Promise<void> {
  await audit(tx, {
    actor,
    action: "shop.tax_number",
    entity: "shop",
    entityId: v.shopId,
    meta: { set: v.set },
    ip: v.ip,
  });
}

/** The shop's tax number, or null. An admin's read is audited. */
export async function readShopTaxNumber(scope: Caller, shopId: string): Promise<string | null> {
  authorise(scope, shopId);
  const read = async (tx: Transaction): Promise<string | null> => {
    const row = await readShopTax(scope, tx, shopId);
    if (!row) throw new AppError("NOT_FOUND");
    return row.taxNumber;
  };
  return scope.kind === "admin"
    ? adminRead(scope, { entity: "shop", entityId: shopId, reason: "shops.tax_number" }, read)
    : transaction(scope, read);
}

/** Saves the number as typed (stored upper-case, without spaces); an empty one clears it. */
// admin-scope: an audited write of one named shop's tax number (admin owner/finance, or its own owner).
export async function saveShopTaxNumber(
  scope: Caller,
  input: { shopId: string; taxNumber: string; ip: string },
): Promise<{ hasNumber: boolean }> {
  const { shopId, ip } = input;
  authorise(scope, shopId);
  const parsed = TAX_NUMBER.safeParse(input.taxNumber);
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "");
  const taxNumber = parsed.data;
  return transaction(scope, async (tx) => {
    if (scope.kind === "shop") {
      // As every owner's settings write: the shop's row locked, and a restricted shop's dashboard is read-only. Only
      // removing the number is always allowed: it can be a personal ID, and the policy keeps it "until the shop removes it".
      if (!(await lockSettingsShop(scope, tx))) throw new AppError("NOT_FOUND");
      if (taxNumber !== null) await assertPlanAllows(scope, tx, "dashboard-edit");
    }
    const shop = await readShopTax(scope, tx, shopId);
    // An archived shop's number is gone for good (0167); its owner can still open Settings, so only a save is refused.
    if (!shop || shop.archived) throw new AppError("NOT_FOUND");
    assertTaxNumberAllowed(shop.country);
    if (taxNumber) {
      await setShopTaxNumber(scope, tx, { shopId, taxNumber });
      // An admin's save takes no lock on the shop: it may have waited for the archive just now, so it looks again.
      if ((await readShopTax(scope, tx, shopId))?.archived !== false)
        throw new AppError("NOT_FOUND");
    }
    const changed = taxNumber !== null || (await clearShopTaxNumber(scope, tx, shopId));
    if (changed) await auditTaxNumber(tx, scope, { shopId, set: taxNumber !== null, ip });
    return { hasNumber: taxNumber !== null };
  });
}
