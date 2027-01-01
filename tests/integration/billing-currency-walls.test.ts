import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { currencyOf, LISTING_PRICE_MAX } from "@/lib/money";
import type { AdminRole } from "@/server/authz/policies";
import { type AdminScope, mintShopScope, publicScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { type Executor, withScope } from "@/server/repos/_base";
import { recordCreditNotePdf } from "@/server/repos/credit-notes";
import { recordInvoicePdf } from "@/server/repos/invoices";
import { makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { admin, SETTINGS, setSettings } from "../support/billing";

/** IC-5 migration 0165, straight against the database roles (docs/plans/countries.md step E, H1, H3, M2, M3). */

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "error";
  }
  return undefined;
}
const rows = <T>(r: unknown): T[] => (r as { rows?: T[] }).rows ?? (r as T[]);
const today = sql`(now() AT TIME ZONE 'Europe/London')::date`;
const WORKER = systemScope("test: the PDF job's write");

/** `currency` undefined = the statement a release from before IC-5 sends. */
const pay = (q: Executor, who: AdminScope, shopId: string, amount: number, currency?: string) => {
  const id = newId();
  const cols = currency ? sql`, currency` : sql``;
  const vals = currency ? sql`, ${currency}` : sql``;
  return q
    .execute(
      sql`INSERT INTO payments (id, shop_id, kind, amount_pence, method, paid_on, period_start, period_end, recorded_by${cols})
          VALUES (${id}, ${shopId}, 'renewal', ${amount}, 'bank_transfer', ${today}, ${today}, ${today} + 30, ${who.userId}${vals})`,
    )
    .then(() => id);
};

async function invoice(
  q: Executor,
  v: {
    shopId: string;
    paymentId: string;
    total: number;
    currency?: string | undefined;
    vat?: boolean;
  },
) {
  const [c] = rows<{ last: number }>(
    await q.execute(sql`INSERT INTO invoice_counter (id, last) VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE SET last = invoice_counter.last + 1 RETURNING last`),
  );
  const seq = Number(c?.last);
  const id = newId();
  const cols = v.currency ? sql`, currency` : sql``;
  const vals = v.currency ? sql`, ${v.currency}` : sql``;
  await q.execute(sql`INSERT INTO invoices (id, number, seq, shop_id, payment_id, issued_on, supply_date, description,
      total_pence, net_pence, vat_pence, vat_rate_bps, supplier, customer, billing_email${cols})
    VALUES (${id}, ${`MOZ-${String(seq).padStart(6, "0")}`}, ${seq}, ${v.shopId}, ${v.paymentId}, ${today}, ${today},
      'Moz Rewards monthly plan', ${v.total}, ${v.vat ? v.total - 1 : v.total}, ${v.vat ? 1 : null},
      ${v.vat ? 2000 : null}, '{"name":"S"}'::jsonb, '{"legalName":"C"}'::jsonb, 'owner@example.com'${vals})`);
  return id;
}

async function creditNote(
  q: Executor,
  who: AdminScope,
  shopId: string,
  invoiceId: string,
  total: number,
) {
  const [c] = rows<{ year: number; last: number }>(
    await q.execute(sql`INSERT INTO credit_note_counter (year, last) VALUES (extract(year FROM ${today})::smallint, 1)
      ON CONFLICT (year) DO UPDATE SET last = credit_note_counter.last + 1 RETURNING year, last`),
  );
  const id = newId();
  const seq = Number(c?.last);
  const supplier = JSON.stringify({
    name: SETTINGS.supplierName,
    address: SETTINGS.supplierAddress,
    companyNumber: SETTINGS.companyNumber,
  });
  await q.execute(sql`INSERT INTO credit_notes (id, number, year, seq, invoice_id, shop_id, issued_on, total_pence,
      net_pence, reason, supplier, customer, issued_by)
    VALUES (${id}, ${`CN-${String(c?.year)}-${String(seq).padStart(5, "0")}`}, ${c?.year}, ${seq}, ${invoiceId}, ${shopId},
      ${today}, ${total}, ${total}, 'Paid twice by mistake', ${supplier}::jsonb, '{"legalName":"C"}'::jsonb, ${who.userId})`);
  return id;
}

describe("[IC-5] migration 0165 walls", () => {
  let finance: AdminScope;
  beforeEach(async () => {
    await setSettings();
    finance = await admin("finance");
  });
  const shopIn = (country: CountryCode) => makeShop({ country });

  it("[IC-5] a payment is only in the currency of its shop's country; a release that names none works in the UK and is refused abroad", async () => {
    for (const country of ["GB", "SA", "IN", "PK"] as const) {
      const shop = await shopIn(country);
      const own = currencyOf(country);
      const wrong = country === "GB" ? "SAR" : "GBP";
      const code = (currency?: string) =>
        pgCode(() => withScope(finance, (q) => pay(q, finance, shop.id, 29_900, currency)));
      expect(await code(own)).toBeUndefined();
      expect(await code(wrong)).toBe("23514");
      expect(await code()).toBe(country === "GB" ? undefined : "23514");
    }
  });

  it("[IC-5] the amount limit is the currency's own", async () => {
    for (const country of ["GB", "SA", "IN", "PK"] as const) {
      const shop = await shopIn(country);
      const currency = currencyOf(country);
      const max = LISTING_PRICE_MAX[currency];
      const code = (amount: number) =>
        pgCode(() => withScope(finance, (q) => pay(q, finance, shop.id, amount, currency)));
      expect(await code(max)).toBeUndefined();
      expect(await code(max + 1)).toBe("23514");
    }
  });

  it("[IC-5] an invoice is in its payment's currency, and none abroad carries UK VAT", async () => {
    const shop = await shopIn("IN");
    const code = (currency: string | undefined, vat = false) =>
      pgCode(() =>
        withScope(finance, async (q) => {
          const paymentId = await pay(q, finance, shop.id, 100_000, "INR");
          await invoice(q, { shopId: shop.id, paymentId, total: 100_000, currency, vat });
        }),
      );
    expect(await code("INR")).toBeUndefined();
    expect(await code("SAR")).toBe("23514");
    expect(await code(undefined)).toBe("23514");
    expect(await code("INR", true)).toBe("23514");
  });

  it("[IC-5] H1/M3: a ₹200,000 invoice and its credit note take no PDF under the old release's keys, only under the currency's", async () => {
    const shop = await shopIn("IN");
    const total = 20_000_000;
    const { invoiceId, noteId } = await withScope(finance, async (q) => {
      const paymentId = await pay(q, finance, shop.id, total, "INR");
      const id = await invoice(q, { shopId: shop.id, paymentId, total, currency: "INR" });
      return { invoiceId: id, noteId: await creditNote(q, finance, shop.id, id, total) };
    });
    // What the old `pdf:invoice` and `pdf:credit-note` jobs write after drawing "£".
    const oldInvoice = `invoices/${shop.id}/${invoiceId}`;
    const oldNote = `credit-notes/${shop.id}/${noteId}`;
    expect(await pgCode(() => recordInvoicePdf(WORKER, invoiceId, `${oldInvoice}.pdf`))).toBe(
      "23514",
    );
    expect(await pgCode(() => recordCreditNotePdf(WORKER, noteId, `${oldNote}.pdf`))).toBe("23514");
    expect(
      await pgCode(() => recordInvoicePdf(WORKER, invoiceId, `${oldInvoice}-INR.pdf`)),
    ).toBeUndefined();
    expect(
      await pgCode(() => recordCreditNotePdf(WORKER, noteId, `${oldNote}-INR.pdf`)),
    ).toBeUndefined();
  });

  it("[IC-5] M2: a Featured payment is in the shop's currency and its currency never changes once recorded", async () => {
    const shop = await shopIn("IN");
    const id = newId();
    await withScope(finance, (q) =>
      q.execute(sql`INSERT INTO featured_slots (id, shop_id, starts_at, ends_at)
                    VALUES (${id}, ${shop.id}, now() + interval '400 days', now() + interval '407 days')`),
    );
    const record = (currency: string | null) =>
      pgCode(() =>
        withScope(finance, (q) =>
          q.execute(sql`UPDATE featured_slots SET amount_pence = 50000, payment_currency = ${currency},
            payment_method = 'cash', paid_on = ${today}, payment_recorded_at = now() WHERE id = ${id}`),
        ),
      );
    expect(await record(null)).toBe("23514");
    expect(await record("SAR")).toBe("23514");
    expect(await record("INR")).toBeUndefined();
    const change = (set: ReturnType<typeof sql>) =>
      pgCode(() =>
        withScope(finance, (q) =>
          q.execute(sql`UPDATE featured_slots SET ${set} WHERE id = ${id}`),
        ),
      );
    expect(await change(sql`payment_currency = NULL`)).toBe("42501");
    expect(await change(sql`payment_currency = 'GBP'`)).toBe("42501");
    expect(await change(sql`cancelled_at = now()`)).toBeUndefined();
  });

  it("[IC-5] H3: a tax number is read and written by its shop's owner and admin owner/finance alone, and never for a UK shop", async () => {
    const [mine, other, uk] = [await shopIn("IN"), await shopIn("SA"), await shopIn("GB")];
    const save = (q: Executor, shopId: string) =>
      q.execute(
        sql`INSERT INTO shop_tax_numbers (shop_id, tax_number) VALUES (${shopId}, '27AAPFU0939F1ZV')`,
      );
    const team = async (shopId: typeof mine.id, role: "owner" | "staff") => {
      const user = await makeUser();
      await makeStaff(shopId, user.id, role);
      return mintShopScope({ userId: user.id, shopId, role });
    };
    const owner = await team(mine.id, "owner");
    expect(await pgCode(() => withScope(owner, (q) => save(q, mine.id)))).toBeUndefined();
    expect(await pgCode(() => withScope(owner, (q) => save(q, other.id)))).toBe("42501");
    expect(await pgCode(() => withScope(finance, (q) => save(q, other.id)))).toBeUndefined();
    expect(await pgCode(() => withScope(finance, (q) => save(q, uk.id)))).toBe("23514");

    const seen = (scope: Parameters<typeof withScope>[0]) =>
      withScope(
        scope,
        async (q) =>
          rows(
            await q.execute(sql`SELECT shop_id FROM shop_tax_numbers
        WHERE shop_id IN (${mine.id}, ${other.id})`),
          ).length,
      );
    expect(await seen(owner)).toBe(1);
    expect(await seen(await team(mine.id, "staff"))).toBe(0);
    expect(await seen(publicScope("test: a visitor"))).toBe(0);
    const roles: [AdminRole, number][] = [
      ["owner", 2],
      ["finance", 2],
      ["support", 0],
      ["moderator", 0],
    ];
    for (const [role, n] of roles) expect(await seen(await admin(role)), role).toBe(n);
    // The worker finds a shop's row to delete it with the archive (0167), and can't read the number.
    expect(await seen(WORKER)).toBe(2);
    expect(
      await pgCode(() =>
        withScope(WORKER, (q) => q.execute(sql`SELECT tax_number FROM shop_tax_numbers`)),
      ),
    ).toBe("42501");
  });

  it("[IC-5] the terms pair check of 0164 is validated", async () => {
    const [c] = rows<{ convalidated: boolean }>(
      await db().execute(
        sql`SELECT convalidated FROM pg_constraint WHERE conname = 'customer_profiles_terms_pair'`,
      ),
    );
    expect(c?.convalidated).toBe(true);
  });

  it("[P5-14] no check of 0165 is left unvalidated (510)", async () => {
    const names = [
      ...["credit_notes_total", "featured_slots_amount", "featured_slots_currency"],
      ...["invoices_currency", "invoices_vat_gbp_only", "payments_amount", "payments_currency"],
    ];
    const found = rows<{ conname: string; convalidated: boolean }>(
      await db().execute(sql`
        SELECT conname, convalidated FROM pg_constraint
         WHERE conname IN (${sql.join(
           names.map((n) => sql`${n}`),
           sql`, `,
         )}) ORDER BY conname`),
    );
    expect(found).toEqual(names.map((conname) => ({ conname, convalidated: true })));
  });
});
