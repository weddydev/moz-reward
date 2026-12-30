import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { currencyOf } from "@/lib/money";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminRole } from "@/server/authz/policies";
import {
  type AdminScope,
  mintCustomerScope,
  mintShopScope,
  publicScope,
  type ShopScope,
  systemScope,
} from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, creditNotes, invoices, receipts, shops } from "@/server/db/schema";
import { isAppError } from "@/server/errors";
import { transaction, withScope } from "@/server/repos/_base";
import { readReceiptShop } from "@/server/repos/approvals";
import { deleteReceiptsAndArchive } from "@/server/repos/shop-archive";
import { setShopTaxNumber } from "@/server/repos/shop-tax-numbers";
import { recordRenewal } from "@/server/services/billing";
import { issueCreditNote } from "@/server/services/credit-notes";
import { loadShopLanding } from "@/server/services/shop-landing";
import { saveBusinessDetails } from "@/server/services/shop-settings";
import { readShopTaxNumber, saveShopTaxNumber } from "@/server/services/shop-tax-number";
import {
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";
import { approvedVisit } from "@/server/testing/visits";
import {
  activate,
  activation,
  activationIn,
  admin,
  IP,
  makeApplication,
  setSettings,
  today,
} from "../support/billing";

/**
 * IC-5 (docs/plans/countries.md, release 2 correction H3): a shop's tax number outside the UK. Its owner and admin
 * owner/finance alone read and write it; it stands on invoices and credit notes, never on a receipt or a public page,
 * and no audit line holds it.
 */

const NUMBER = "27AAPFU0939F1ZV";

type Refusal = { code: string; message: string; field?: string };
async function refusal(run: () => Promise<unknown>): Promise<Refusal | null> {
  try {
    await run();
  } catch (err) {
    if (!isAppError(err)) throw err;
    const field = Object.keys(err.fieldErrors ?? {})[0];
    return { code: err.code, message: err.message, ...(field ? { field } : {}) };
  }
  return null;
}

async function member(shopId: ShopScope["shopId"], role: "owner" | "staff") {
  const user = await makeUser();
  await makeStaff(shopId, user.id, role);
  return mintShopScope({ userId: user.id, shopId, role });
}
async function shopWithOwner(country: CountryCode) {
  const shop = await makeShop({ country, status: "active" });
  return { id: shop.id, shopCode: shop.shopCode, owner: await member(shop.id, "owner") };
}
const save = (scope: ShopScope | AdminScope, shopId: string, taxNumber: string) =>
  saveShopTaxNumber(scope, { shopId, taxNumber, ip: IP });
const storedNumber = async (shopId: string) => {
  const res = await db().execute(
    sql`SELECT tax_number FROM shop_tax_numbers WHERE shop_id = ${shopId}`,
  );
  return (res as unknown as { tax_number: string }[])[0]?.tax_number ?? null;
};
const auditOf = (shopId: string) =>
  db()
    .select({ meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "shop.tax_number"), eq(auditLogs.entityId, shopId)))
    .orderBy(auditLogs.id);
/** Every audit row that holds the number anywhere: must stay empty. */
const auditsWith = async (value: string) =>
  (
    await db()
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(sql`${auditLogs.meta}::text ILIKE ${`%${value}%`}`)
  ).length;

describe("[IC-5] a shop's tax number: who reads and writes it", () => {
  it("[IC-5] the owner saves it upper-case without spaces, replaces and clears it; the audit says only set or cleared", async () => {
    const shop = await shopWithOwner("IN");
    const mine = "29abcde 1234 f1z7";
    expect(await readShopTaxNumber(shop.owner, shop.id)).toBeNull();
    expect(await save(shop.owner, shop.id, ` ${mine} `)).toEqual({ hasNumber: true });
    expect(await readShopTaxNumber(shop.owner, shop.id)).toBe("29ABCDE1234F1Z7");
    expect(await save(shop.owner, shop.id, "300-123456789")).toEqual({ hasNumber: true });
    expect(await storedNumber(shop.id)).toBe("300-123456789");
    expect(await save(shop.owner, shop.id, "  ")).toEqual({ hasNumber: false });
    expect(await storedNumber(shop.id)).toBeNull();
    // Nothing left to clear: nothing happened, so no audit line.
    expect(await save(shop.owner, shop.id, "")).toEqual({ hasNumber: false });
    expect((await auditOf(shop.id)).map((r) => r.meta)).toEqual([
      { set: true },
      { set: true },
      { set: false },
    ]);
    expect(await auditsWith("29ABCDE1234F1Z7")).toBe(0);
    expect(await auditsWith("300-123456789")).toBe(0);
  });

  it("[IC-5] admin owner and finance read and write any shop's; support and moderators neither", async () => {
    const shop = await shopWithOwner("SA");
    for (const role of ["owner", "finance"] as const) {
      const scope = await admin(role);
      await save(scope, shop.id, NUMBER);
      expect(await readShopTaxNumber(scope, shop.id), role).toBe(NUMBER);
      expect((await refusal(() => readShopTaxNumber(scope, newId())))?.code).toBe("NOT_FOUND");
      expect((await refusal(() => save(scope, newId(), NUMBER)))?.code).toBe("NOT_FOUND");
    }
    for (const role of ["support", "moderator"] satisfies AdminRole[]) {
      const scope = await admin(role);
      expect((await refusal(() => readShopTaxNumber(scope, shop.id)))?.code, role).toBe(
        "FORBIDDEN",
      );
      expect((await refusal(() => save(scope, shop.id, "")))?.code, role).toBe("FORBIDDEN");
    }
    expect(await storedNumber(shop.id)).toBe(NUMBER);
    expect(await auditsWith(NUMBER)).toBe(0);
  });

  it("[IC-5] another shop's owner, any staff and a customer are refused, and change nothing", async () => {
    const [shop, other] = [await shopWithOwner("IN"), await shopWithOwner("PK")];
    await save(shop.owner, shop.id, NUMBER);
    const customer = mintCustomerScope({ userId: (await makeUser()).id });
    const callers: [string, ShopScope, string][] = [
      ["another shop's owner", other.owner, "NOT_FOUND"],
      ["another shop's staff", await member(other.id, "staff"), "FORBIDDEN"],
      ["the shop's own staff", await member(shop.id, "staff"), "FORBIDDEN"],
      ["a customer", customer as unknown as ShopScope, "FORBIDDEN"],
    ];
    for (const [who, scope, code] of callers) {
      expect((await refusal(() => readShopTaxNumber(scope, shop.id)))?.code, who).toBe(code);
      expect((await refusal(() => save(scope, shop.id, "STOLEN-1")))?.code, who).toBe(code);
      expect((await refusal(() => save(scope, shop.id, "")))?.code, who).toBe(code);
    }
    expect(await storedNumber(shop.id)).toBe(NUMBER);
    expect(await readShopTaxNumber(other.owner, other.id)).toBeNull();
  });

  it("[IC-5] a UK shop and a malformed number are refused in words, without repeating the number", async () => {
    const [uk, abroad] = [await shopWithOwner("GB"), await shopWithOwner("PK")];
    for (const scope of [uk.owner, await admin("finance")]) {
      expect(await refusal(() => save(scope, uk.id, NUMBER))).toEqual({
        code: "VALIDATION",
        message: "Only a shop outside the UK has a tax number here.",
        field: "taxNumber",
      });
    }
    expect(await storedNumber(uk.id)).toBeNull();
    for (const bad of ["1234", "A".repeat(21), "12345_678", "١٢٣٤٥٦"]) {
      expect(await refusal(() => save(abroad.owner, abroad.id, bad)), bad).toEqual({
        code: "VALIDATION",
        message: "Enter a tax number of 5 to 20 letters, digits or hyphens.",
        field: "taxNumber",
      });
    }
    expect(await storedNumber(abroad.id)).toBeNull();
  });
});

describe("[IC-5] a shop's tax number on its bills, and nowhere else", () => {
  let owner: AdminScope;
  beforeEach(async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    owner = await admin("owner");
    await setSettings();
  });

  const customerOf = async (invoiceId: string) =>
    (await db().select().from(invoices).where(eq(invoices.id, invoiceId)))[0]?.customer;
  const renew = (shopId: string, country: CountryCode) =>
    recordRenewal(owner, {
      shopId,
      requestId: newId(),
      months: 1,
      payment: {
        amountPence: 5_000,
        method: "card",
        reference: null,
        paidOn: today(),
        shownCurrency: currencyOf(country),
      },
      ip: IP,
    });

  it("[IC-5] given at approval: saved, on the first invoice, its credit note and the renewal; cleared: gone from the next", async () => {
    const app = await makeApplication({ country: "IN" });
    const shop = await activate(owner, {
      ...activationIn("IN", app.id),
      taxNumber: "27aapfu 0939f1zv",
    });
    expect(await storedNumber(shop.shopId)).toBe(NUMBER);
    expect((await auditOf(shop.shopId)).map((r) => r.meta)).toEqual([{ set: true }]);
    expect((await customerOf(shop.invoiceId))?.taxNumber).toBe(NUMBER);

    const sessionId = `sess-${newId()}`;
    const { invoiceId } = shop;
    await storeStepUpGrant({ sessionId, userId: owner.userId, invoiceId, purpose: "credit-note" });
    const note = await issueCreditNote(
      owner,
      { invoiceId, amountPence: 100, reason: "Wrong plan", shownCurrency: "INR" },
      { sessionId, ip: IP },
    );
    const [row] = await db().select().from(creditNotes).where(eq(creditNotes.id, note.id));
    expect(row?.customer.taxNumber).toBe(NUMBER);

    expect((await customerOf((await renew(shop.shopId, "IN")).invoiceId))?.taxNumber).toBe(NUMBER);
    await save(owner, shop.shopId, "");
    expect(await customerOf((await renew(shop.shopId, "IN")).invoiceId)).not.toHaveProperty(
      "taxNumber",
    );
    // An issued invoice keeps what it said.
    expect((await customerOf(shop.invoiceId))?.taxNumber).toBe(NUMBER);
    expect(await auditsWith(NUMBER)).toBe(0);
  });

  it("[IC-5] approving without one, or with it left empty, works as before; in the UK a number is refused and nothing is created", async () => {
    for (const taxNumber of [undefined, null, " "]) {
      const app = await makeApplication({ country: "PK" });
      const shop = await activate(owner, {
        ...activationIn("PK", app.id),
        ...(taxNumber === undefined ? {} : { taxNumber }),
      });
      expect(await storedNumber(shop.shopId)).toBeNull();
      expect(await customerOf(shop.invoiceId)).not.toHaveProperty("taxNumber");
      expect(await auditOf(shop.shopId)).toEqual([]);
    }
    const uk = await makeApplication({ country: "GB" });
    expect(
      await refusal(() => activate(owner, { ...activation(uk.id), taxNumber: NUMBER })),
    ).toEqual({
      code: "VALIDATION",
      message: "Only a shop outside the UK has a tax number here.",
      field: "taxNumber",
    });
    const res = await db().execute(sql`SELECT status FROM applications WHERE id = ${uk.id}`);
    expect([...res]).toEqual([{ status: "pending" }]);
  });

  it("[IC-5] a shop abroad keeps no UK VAT number, sent by hand or left from before; a UK shop does", async () => {
    const vatOf = async (id: Awaited<ReturnType<typeof shopWithOwner>>["id"]) =>
      (await db().select({ vat: shops.vatNumber }).from(shops).where(eq(shops.id, id)))[0]?.vat;
    const details = { googlePlaceId: "", vatNumber: "GBGD001", ip: IP };
    const abroad = await shopWithOwner("SA");
    await db().update(shops).set({ vatNumber: "GBGD001" }).where(eq(shops.id, abroad.id));
    // Left from before and nobody has saved since: no receipt prints it.
    const onReceipt = (scope: ShopScope) =>
      transaction(scope, async (tx) => (await readReceiptShop(scope, tx)).vatNumber);
    expect(await onReceipt(abroad.owner)).toBeNull();
    await saveBusinessDetails(abroad.owner, details);
    expect(await vatOf(abroad.id)).toBeNull();
    const uk = await shopWithOwner("GB");
    await saveBusinessDetails(uk.owner, details);
    expect(await vatOf(uk.id)).toBe("GBGD001");
    expect(await onReceipt(uk.owner)).toBe("GBGD001");
  });

  it("[IC-5] a restricted shop's owner can still remove the number, but not save one", async () => {
    const shop = await shopWithOwner("IN");
    await save(shop.owner, shop.id, NUMBER);
    await db().update(shops).set({ status: "restricted" }).where(eq(shops.id, shop.id));
    expect((await refusal(() => save(shop.owner, shop.id, "300-123456789")))?.code).toBe(
      "PLAN_RESTRICTED",
    );
    expect(await storedNumber(shop.id)).toBe(NUMBER);
    expect(await save(shop.owner, shop.id, "")).toEqual({ hasNumber: false });
    expect(await storedNumber(shop.id)).toBeNull();
  });

  it("[IC-5] archiving a closed shop deletes its number, nobody else's, and none can be saved after", async () => {
    const [gone, open] = [await shopWithOwner("IN"), await shopWithOwner("IN")];
    await save(gone.owner, gone.id, NUMBER);
    await save(open.owner, open.id, NUMBER);
    await db().update(shops).set({ status: "closed" }).where(eq(shops.id, gone.id));
    await db()
      .update(shops)
      .set({ closedAt: sql`now() - interval '29 days'` })
      .where(eq(shops.id, gone.id));
    const worker = systemScope("test: the shops-archive sweep");
    // Before the 30 redeem days are over, and at a shop that is open, the worker deletes none; it never reads one.
    for (const id of [gone.id, open.id]) {
      await expect(
        transaction(worker, (tx) =>
          withScope(
            worker,
            (q) => q.execute(sql`DELETE FROM shop_tax_numbers WHERE shop_id = ${id}`),
            tx,
          ),
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      expect(await storedNumber(id)).toBe(NUMBER);
    }
    await expect(
      transaction(worker, (tx) =>
        withScope(worker, (q) => q.execute(sql`SELECT tax_number FROM shop_tax_numbers`), tx),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });

    await db()
      .update(shops)
      .set({ closedAt: sql`now() - interval '31 days'` })
      .where(eq(shops.id, gone.id));
    expect(
      await transaction(worker, (tx) => deleteReceiptsAndArchive(worker, tx, gone.id)),
    ).not.toBeNull();
    expect(await storedNumber(gone.id)).toBeNull();
    expect(await storedNumber(open.id)).toBe(NUMBER);
    const finance = await admin("finance");
    expect((await refusal(() => save(finance, gone.id, NUMBER)))?.code).toBe("NOT_FOUND");
    // Its owner still opens Settings (the team's access doesn't end with the shop): no number, not an error.
    expect(await readShopTaxNumber(gone.owner, gone.id)).toBeNull();
    // The wall under it: no role writes one for an archived shop.
    await expect(
      db().execute(
        sql`INSERT INTO shop_tax_numbers (shop_id, tax_number) VALUES (${gone.id}, ${NUMBER})`,
      ),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  it("[IC-5] a number being saved while the shop is archived goes too: the archive waits for the save", async () => {
    const shop = await shopWithOwner("IN");
    await db().update(shops).set({ status: "closed" }).where(eq(shops.id, shop.id));
    // Closing stamps the time itself, so it is moved back afterwards.
    await db()
      .update(shops)
      .set({ closedAt: sql`now() - interval '31 days'` })
      .where(eq(shops.id, shop.id));
    const worker = systemScope("test: the shops-archive sweep");
    const finance = await admin("finance");
    let archive: Promise<unknown> = Promise.resolve();
    await transaction(finance, async (tx) => {
      await setShopTaxNumber(finance, tx, { shopId: shop.id, taxNumber: NUMBER });
      archive = transaction(worker, (w) => deleteReceiptsAndArchive(worker, w, shop.id));
      await new Promise((r) => setTimeout(r, 300)); // the archive has reached the shop, and must be waiting
    });
    expect(await archive).not.toBeNull();
    expect(await storedNumber(shop.id)).toBeNull();
  });

  it("[IC-5] an admin's save that waits for a running archive is refused and leaves no number", async () => {
    const shop = await shopWithOwner("IN");
    await db().update(shops).set({ status: "closed" }).where(eq(shops.id, shop.id));
    await db()
      .update(shops)
      .set({ closedAt: sql`now() - interval '31 days'` })
      .where(eq(shops.id, shop.id));
    const worker = systemScope("test: the shops-archive sweep");
    const finance = await admin("finance");
    let saving: Promise<Refusal | null> = Promise.resolve(null);
    await transaction(worker, async (tx) => {
      await deleteReceiptsAndArchive(worker, tx, shop.id);
      saving = refusal(() => save(finance, shop.id, NUMBER));
      await new Promise((r) => setTimeout(r, 300)); // the save has reached the shop, and must be waiting
    });
    expect((await saving)?.code).toBe("NOT_FOUND");
    expect(await storedNumber(shop.id)).toBeNull();
  });

  it("[IC-5] H3: never on a customer's receipt, in the public scope or in the shop page's data", async () => {
    const shop = await shopWithOwner("IN");
    await save(shop.owner, shop.id, NUMBER);
    expect(await storedNumber(shop.id)).toBe(NUMBER);
    await makeProgramme(shop.id, 1_000);
    const customer = await makeUser();
    const { receiptId } = await approvedVisit(await makeMembership(customer.id, shop.id), {
      amountPence: 45_000,
      items: ["Chai"],
    });
    const [receipt] = await db().select().from(receipts).where(eq(receipts.id, receiptId));
    expect(receipt?.shopId).toBe(shop.id);
    expect(JSON.stringify(receipt)).not.toContain(NUMBER);

    const landing = await loadShopLanding(shop.shopCode);
    expect(landing.kind).not.toBe("none");
    expect(JSON.stringify(landing)).not.toContain(NUMBER);
    const [row] = await db().select().from(shops).where(eq(shops.id, shop.id));
    expect(JSON.stringify(row)).not.toContain(NUMBER);
    for (const scope of [
      publicScope("test: a visitor"),
      mintCustomerScope({ userId: customer.id }),
    ]) {
      const seen = await withScope(scope, (q) =>
        q.execute(sql`SELECT 1 FROM shop_tax_numbers WHERE shop_id = ${shop.id}`),
      );
      expect([...seen], scope.kind).toEqual([]);
      const open = await withScope(scope, (q) =>
        q.execute(sql`SELECT to_jsonb(s)::text AS t FROM shops s WHERE s.id = ${shop.id}`),
      );
      expect([...open], scope.kind).toHaveLength(1);
      expect(JSON.stringify([...open])).not.toContain(NUMBER);
    }
  });
});
