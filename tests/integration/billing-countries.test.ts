import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { type Currency, currencyOf } from "@/lib/money";
import { NO_PLAN_PRICES } from "@/lib/plan-prices";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, creditNotes, invoices, payments, planPrices } from "@/server/db/schema";
import { readAdminShopDetail } from "@/server/services/admin-shops";
import { readPlansPage, readShopInvoices, recordRenewal } from "@/server/services/billing";
import { issueCreditNote, readCreditNotesPage } from "@/server/services/credit-notes";
import { createSlot, readFeaturedPage, recordSlotPayment } from "@/server/services/featured-slots";
import {
  activate,
  activation,
  admin,
  IP,
  makeApplication,
  setSettings,
  today,
} from "../support/billing";

/** IC-5 (docs/plans/countries.md, release 2 step E and its corrections): the billing services in the shop's currency. */

const ABROAD: readonly CountryCode[] = ["SA", "IN", "PK"];

async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return { code: e.code ?? "error", message: e.message ?? "" };
  }
  return {};
}

const money = (amountPence: number, shownCurrency?: Currency) => ({
  amountPence,
  method: "bank_transfer" as const,
  reference: null,
  paidOn: today(),
  ...(shownCurrency ? { shownCurrency } : {}),
});

async function approve(owner: AdminScope, country: CountryCode, amount = 29_900) {
  const app = await makeApplication({ country });
  return activate(owner, activation(app.id, { payment: money(amount, currencyOf(country)) }));
}
const invoiceOf = async (id: string) => {
  const [row] = await db().select().from(invoices).where(eq(invoices.id, id));
  if (!row) throw new Error("no invoice");
  return row;
};
const paymentsOf = (shopId: string) =>
  db().select().from(payments).where(eq(payments.shopId, shopId));
const metaOf = async (action: string, entityId: string) => {
  const [row] = await db()
    .select({ meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.entityId, entityId)));
  return row?.meta;
};
const renewal = (shopId: string, amount: number, shown?: Currency) => ({
  shopId,
  requestId: newId(),
  months: 1,
  payment: money(amount, shown),
  ip: IP,
});

async function credit(
  who: AdminScope,
  input: { invoiceId: string; amountPence: number; shownCurrency?: Currency },
) {
  const sessionId = `sess-${newId()}`;
  await storeStepUpGrant({
    sessionId,
    userId: who.userId,
    invoiceId: input.invoiceId,
    purpose: "credit-note",
  });
  return issueCreditNote(
    who,
    { reason: "Charged for the wrong month", ...input },
    { sessionId, ip: IP },
  );
}

describe("[IC-5] billing in the shop's currency", () => {
  let owner: AdminScope;

  beforeEach(async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    owner = await admin("owner");
    // We are registered for VAT: a UK invoice splits it, one abroad never does.
    await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
  });

  it("[IC-5] approving and renewing abroad: the payment and invoice are in the shop's currency, without any VAT", async () => {
    for (const country of ABROAD) {
      const currency = currencyOf(country);
      const shop = await approve(owner, country);
      const renewed = await recordRenewal(owner, renewal(shop.shopId, 12_050, currency));
      expect((await paymentsOf(shop.shopId)).map((p) => p.currency)).toEqual([currency, currency]);
      for (const [id, total] of [
        [shop.invoiceId, 29_900],
        [renewed.invoiceId, 12_050],
      ] as const) {
        const inv = await invoiceOf(id);
        expect(inv).toMatchObject({
          currency,
          totalPence: total,
          netPence: total,
          vatPence: null,
          vatRateBps: null,
        });
        expect(inv.supplier).not.toHaveProperty("vatNumber");
        expect(await metaOf("invoice.issue", id)).toMatchObject({ currency, totalPence: total });
      }
      expect(await metaOf("payment.record", renewed.paymentId)).toMatchObject({ currency });
    }
  });

  it("[IC-5] a UK approval is as before: pounds, the VAT split and our VAT number", async () => {
    const shop = await approve(owner, "GB", 1900);
    const inv = await invoiceOf(shop.invoiceId);
    expect(inv).toMatchObject({ currency: "GBP", netPence: 1583, vatPence: 317, vatRateBps: 2000 });
    expect(inv.supplier.vatNumber).toBe("GB123456789");
    expect(Object.keys(inv.customer).sort()).toEqual(["address", "legalName"]);
  });

  it("[IC-5] M1: a stale form that showed pounds is refused abroad and records nothing; so is a foreign one in the UK", async () => {
    const count = async () => (await db().select({ id: invoices.id }).from(invoices)).length;
    const before = await count();
    const app = await makeApplication({ country: "SA" });
    const stale = activation(app.id, { payment: money(29_900) });
    const refused = await refusal(() => activate(owner, stale));
    expect(refused.code).toBe("VALIDATION");
    expect(refused.message).toMatch(/reload the page/);
    expect(await count()).toBe(before);

    const saudi = await approve(owner, "SA");
    expect(await refusal(() => recordRenewal(owner, renewal(saudi.shopId, 29_900)))).toMatchObject({
      code: "VALIDATION",
      message: refused.message,
    });
    const uk = await approve(owner, "GB", 1900);
    expect((await refusal(() => recordRenewal(owner, renewal(uk.shopId, 1900, "SAR")))).code).toBe(
      "VALIDATION",
    );
    expect(await paymentsOf(saudi.shopId)).toHaveLength(1);
    expect(await paymentsOf(uk.shopId)).toHaveLength(1);
  });

  it("[IC-5] two approvals at once, one in the UK and one in Saudi Arabia, take two numbers without a gap", async () => {
    const first = await approve(owner, "GB", 1900);
    const start = (await invoiceOf(first.invoiceId)).seq;
    const both = await Promise.all([approve(owner, "GB", 1900), approve(owner, "SA")]);
    const seqs = await Promise.all(both.map(async (s) => (await invoiceOf(s.invoiceId)).seq));
    expect(seqs.sort((a, b) => a - b)).toEqual([start + 1, start + 2]);
  });

  it("[IC-5] M3: a ₹200,000 invoice is credited in rupees; a dialog that showed pounds is refused", async () => {
    const shop = await approve(owner, "IN", 20_000_000);
    const input = { invoiceId: shop.invoiceId, amountPence: 20_000_000 };
    expect((await refusal(() => credit(owner, { ...input, amountPence: 500 }))).message).toMatch(
      /reload the page/,
    );
    const note = await credit(owner, { ...input, shownCurrency: "INR" });
    expect(note).toMatchObject({ currency: "INR", totalPence: 20_000_000, leftPence: 0 });
    expect(note.number).toMatch(/^CN-\d{4}-\d{5}$/);
    const [row] = await db().select().from(creditNotes).where(eq(creditNotes.id, note.id));
    expect(row?.supplier).not.toHaveProperty("vatNumber");
    expect(await metaOf("credit_note.issue", note.id)).toMatchObject({ currency: "INR" });
    expect((await readCreditNotesPage(owner)).find((n) => n.id === note.id)?.currency).toBe("INR");
  });

  it("[IC-5] an old invoice in pounds of a shop abroad is credited in pounds, by the invoice", async () => {
    const uk = await approve(owner, "GB", 1900);
    // The invoice was issued in pounds before IC-5; only the shop's row says it is in Pakistan.
    await db().execute(sql`UPDATE shops SET country = 'PK' WHERE id = ${uk.shopId}`);
    const note = await credit(owner, { invoiceId: uk.invoiceId, amountPence: 1900 });
    expect(note.currency).toBe("GBP");
  });

  it("[IC-5] the lists name each row's currency", async () => {
    const pk = await approve(owner, "PK");
    const uk = await approve(owner, "GB", 1900);
    await db().insert(planPrices).values({ currency: "PKR", monthlyMinor: 699_900 });
    const page = await readPlansPage(owner, { type: null, page: 0 });
    // Step F: the renewal form and the prices card get what is saved, in the same read.
    expect(page.prices).toEqual({ ...NO_PLAN_PRICES, PKR: { monthly: 699_900, lifetime: null } });
    const currencies = new Map(page.invoices.map((i) => [i.shopId, i.currency]));
    expect([currencies.get(pk.shopId), currencies.get(uk.shopId)]).toEqual(["PKR", "GBP"]);
    const countries = new Map(page.plans.map((p) => [p.shopId, p.country]));
    expect([countries.get(pk.shopId), countries.get(uk.shopId)]).toEqual(["PK", "GB"]);
    expect((await readShopInvoices(owner, pk.shopId)).map((i) => i.currency)).toEqual(["PKR"]);
    const detail = await readAdminShopDetail(owner, pk.shopId);
    expect(JSON.stringify(detail)).toContain('"currency":"PKR"');
  });

  it("[IC-5] a Featured payment for an Indian shop is in rupees and issues no invoice", async () => {
    const shop = await approve(owner, "IN");
    const before = (await db().select().from(invoices)).length;
    const slot = await createSlot(
      owner,
      {
        shopCode: shop.shopCode,
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 90_000_000).toISOString(),
        requestId: newId(),
      },
      IP,
    );
    const { slotId } = slot;
    const stale = await refusal(() =>
      recordSlotPayment(owner, { slotId, payment: money(500_000) }, IP),
    );
    expect(stale).toMatchObject({ code: "VALIDATION" });
    await recordSlotPayment(owner, { slotId, payment: money(500_000, "INR") }, IP);
    const page = await readFeaturedPage(owner);
    expect(page.current.find((s) => s.id === slotId)).toMatchObject({
      amountPence: 500_000,
      paymentCurrency: "INR",
    });
    expect(await metaOf("featured_slot.payment", slotId)).toMatchObject({ currency: "INR" });
    expect((await db().select().from(invoices)).length).toBe(before);
  });
});
