import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vatSplit } from "@/lib/billing";
import { creditNoteNumber } from "@/lib/credit-notes";
import { newId } from "@/lib/id";
import { storeStepUpGrant } from "@/server/auth/step-up";
import type { Principal } from "@/server/authz/policies";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { type AdminScope, mintShopScope, systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { auditLogs, creditNotes, invoices, outbox } from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import { renderCreditNoteJob } from "@/server/jobs/credit-note-pdf-job";
import { withScope } from "@/server/repos/_base";
import { issueCreditNote } from "@/server/services/credit-notes";
import { makeStaff, makeUser } from "../fixtures/factories";
import { activate, activation, admin, IP, makeApplication, setSettings } from "../support/billing";
import { pdfPageText } from "../support/pdf-render";
import { ensureBucket } from "../support/storage";

// The download route reads the session through next/headers: outside a request there is none.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { GET: adminCreditNote } = await import("@/app/api/admin/credit-notes/[id]/route");

/**
 * P2-12 step E, C-133 (plan docs/phases/P2-12-plan.md §5): credit notes against an immutable invoice. The service
 * (step-up bound to the invoice, the per-invoice cap, gap-free per-year numbers, PDF job, audit), migration 0062's
 * walls straight against the database roles, the PDF job and the admin download.
 */

beforeAll(async () => {
  await ensureBucket();
});

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "error";
  }
  return undefined;
}

async function appCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    return (err as { code?: string }).code ?? "error";
  }
  return undefined;
}

const year = (): number =>
  Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric" }).format(
      new Date(),
    ),
  );

const counterLast = async (): Promise<number> => {
  const r = await db().execute<{ last: number }>(
    sql`SELECT last FROM credit_note_counter WHERE year = ${year()}`,
  );
  const rows = (r as unknown as { rows?: { last: number }[] }).rows ?? r;
  return rows[0]?.last ?? 0;
};

const noteRow = async (id: string) => {
  const [row] = await db().select().from(creditNotes).where(eq(creditNotes.id, id));
  if (!row) throw new Error("no credit note");
  return row;
};

const notesOf = (invoiceId: string) =>
  db().select().from(creditNotes).where(eq(creditNotes.invoiceId, invoiceId));

const principal = (userId: string): Promise<Principal | null> =>
  loadPrincipal({ userId, mfaVerified: true, sessionCreatedAt: new Date() });

/** Stands in for the admin typing a TOTP code for this invoice (the grant the code would have stored). */
async function issue(
  scope: AdminScope,
  input: { invoiceId: string; amountPence: number; reason?: string },
  opts: { grant?: boolean; grantFor?: string; sessionId?: string } = {},
) {
  const sessionId = opts.sessionId ?? `sess-${newId()}`;
  if (opts.grant !== false) {
    await storeStepUpGrant({
      sessionId,
      userId: scope.userId,
      invoiceId: opts.grantFor ?? input.invoiceId,
      purpose: "credit-note",
    });
  }
  return issueCreditNote(
    scope,
    { reason: "Charged for the wrong month", ...input },
    { sessionId, ip: IP },
  );
}

describe("[P2-12] credit notes (C-133)", () => {
  let owner: AdminScope;
  let finance: AdminScope;
  let support: AdminScope;

  beforeEach(async () => {
    owner = await admin("owner");
    finance = await admin("finance");
    support = await admin("support");
    await setSettings();
  });

  async function invoiced(amountPence = 1900) {
    const app = await makeApplication();
    const input = activation(app.id);
    return activate(finance, { ...input, payment: { ...input.payment, amountPence } });
  }

  it("[P2-12] finance issues a credit note: gap-free number, the invoice's customer, today's supplier, PDF job, audit", async () => {
    const inv = await invoiced();
    const before = await counterLast();
    const out = await issue(finance, { invoiceId: inv.invoiceId, amountPence: 500 });
    expect(out.number).toBe(creditNoteNumber(year(), before + 1));
    expect(out).toMatchObject({ totalPence: 500, leftPence: 1400 });

    const row = await noteRow(out.id);
    const [invoice] = await db().select().from(invoices).where(eq(invoices.id, inv.invoiceId));
    expect(row).toMatchObject({
      invoiceId: inv.invoiceId,
      shopId: inv.shopId,
      year: year(),
      seq: before + 1,
      totalPence: 500,
      netPence: 500,
      vatPence: null,
      vatRateBps: null,
      reason: "Charged for the wrong month",
      customer: invoice?.customer,
      supplier: {
        name: "Moz Rewards Ltd",
        address: "2 Market Street, London, E1 6AN",
        companyNumber: "12345678",
      },
      issuedBy: finance.userId,
      pdfKey: null,
    });
    const jobs = await db()
      .select({ scopeKind: outbox.scopeKind, payload: outbox.payload })
      .from(outbox)
      .where(
        and(
          eq(outbox.queue, "pdf"),
          eq(outbox.jobName, "credit-note"),
          sql`${outbox.payload} -> 'data' ->> 'creditNoteId' = ${out.id}`,
        ),
      );
    expect(jobs).toEqual([
      { scopeKind: "admin", payload: { v: 1, data: { creditNoteId: out.id } } },
    ]);
    const [entry] = await db()
      .select({ action: auditLogs.action, meta: auditLogs.meta })
      .from(auditLogs)
      .where(eq(auditLogs.entityId, out.id));
    expect(entry?.action).toBe("credit_note.issue");
    expect(entry?.meta).toMatchObject({
      invoiceId: inv.invoiceId,
      number: out.number,
      totalPence: 500,
    });
    expect(JSON.stringify(entry?.meta)).not.toContain("wrong month");

    // The next one is the next number; the invoice itself never changed.
    const next = await issue(owner, { invoiceId: inv.invoiceId, amountPence: 1400 });
    expect(next.number).toBe(creditNoteNumber(year(), before + 2));
    const [after] = await db().select().from(invoices).where(eq(invoices.id, inv.invoiceId));
    expect(after?.totalPence).toBe(invoice?.totalPence);
  });

  it("[P2-12] a VAT invoice is credited at its rate with its VAT number; a later VAT change doesn't move it", async () => {
    await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
    const inv = await invoiced(1900);
    await setSettings({ vatRegistered: false, vatNumber: null, vatRateBps: null });
    const out = await issue(owner, { invoiceId: inv.invoiceId, amountPence: 1200 });
    expect(await noteRow(out.id)).toMatchObject({
      totalPence: 1200,
      netPence: 1000,
      vatPence: 200,
      vatRateBps: 2000,
      supplier: { vatNumber: "GB123456789" },
    });
  });

  it("[P2-12] the credit notes of an invoice never add up to more than its total", async () => {
    const inv = await invoiced(1900);
    const over = await issue(finance, { invoiceId: inv.invoiceId, amountPence: 1901 }).catch(
      (e: unknown) => e,
    );
    expect(over).toMatchObject({
      code: "VALIDATION",
      fieldErrors: {
        amountPence: ["That is more than is left to credit on this invoice (£19.00)."],
      },
    });
    await issue(finance, { invoiceId: inv.invoiceId, amountPence: 1000 });
    await expect(issue(finance, { invoiceId: inv.invoiceId, amountPence: 901 })).rejects.toThrow(
      "(£9.00)",
    );
    await issue(finance, { invoiceId: inv.invoiceId, amountPence: 900 });
    await expect(issue(finance, { invoiceId: inv.invoiceId, amountPence: 1 })).rejects.toThrow(
      "already fully credited",
    );
    expect(await notesOf(inv.invoiceId)).toHaveLength(2);
  });

  it("[P2-12] concurrent issuers on one invoice queue: one passes the cap, the other is refused and its number given back", async () => {
    const inv = await invoiced(1900);
    const before = await counterLast();
    const results = await Promise.allSettled([
      issue(finance, { invoiceId: inv.invoiceId, amountPence: 1500 }),
      issue(owner, { invoiceId: inv.invoiceId, amountPence: 1500 }),
      issue(finance, { invoiceId: inv.invoiceId, amountPence: 1500 }),
    ]);
    const passed = results.filter((r) => r.status === "fulfilled");
    expect(passed).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      expect(r.reason).toMatchObject({ code: "VALIDATION" });
    }
    expect(await notesOf(inv.invoiceId)).toHaveLength(1);
    expect(await counterLast()).toBe(before + 1);
  });

  it("[P2-12] needs a step-up for this invoice, used once; nothing is written without it", async () => {
    const inv = await invoiced();
    const other = await invoiced();
    const before = await counterLast();
    expect(
      await appCode(() =>
        issue(finance, { invoiceId: inv.invoiceId, amountPence: 100 }, { grant: false }),
      ),
    ).toBe("MFA_REQUIRED");
    expect(
      await appCode(() =>
        issue(
          finance,
          { invoiceId: inv.invoiceId, amountPence: 100 },
          { grantFor: other.invoiceId },
        ),
      ),
    ).toBe("MFA_REQUIRED");
    expect(await notesOf(inv.invoiceId)).toHaveLength(0);
    expect(await counterLast()).toBe(before);

    const sessionId = `sess-${newId()}`;
    await issue(finance, { invoiceId: inv.invoiceId, amountPence: 100 }, { sessionId });
    expect(
      await appCode(() =>
        issue(finance, { invoiceId: inv.invoiceId, amountPence: 100 }, { sessionId, grant: false }),
      ),
    ).toBe("MFA_REQUIRED");
    // A refused issue (over the cap) keeps the grant for the corrected try.
    await expect(
      issue(finance, { invoiceId: inv.invoiceId, amountPence: 5000 }, { sessionId }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await issue(
      finance,
      { invoiceId: inv.invoiceId, amountPence: 100 },
      { sessionId, grant: false },
    );
    expect(await notesOf(inv.invoiceId)).toHaveLength(2);
  });

  it("[P2-12] only owner/finance issue; unknown invoice → NOT_FOUND; no invoice details → refused", async () => {
    const inv = await invoiced();
    for (const role of ["support", "moderator"] as const) {
      const who = role === "support" ? support : await admin(role);
      expect(await appCode(() => issue(who, { invoiceId: inv.invoiceId, amountPence: 100 }))).toBe(
        "FORBIDDEN",
      );
    }
    expect(await appCode(() => issue(owner, { invoiceId: newId(), amountPence: 100 }))).toBe(
      "NOT_FOUND",
    );
    expect(
      await appCode(() =>
        issue(owner, { invoiceId: inv.invoiceId, amountPence: 100, reason: "x" }),
      ),
    ).toBe("VALIDATION");
    await db().execute(sql`ALTER TABLE invoice_settings DISABLE TRIGGER USER`);
    try {
      await db().execute(sql`DELETE FROM invoice_settings`);
    } finally {
      await db().execute(sql`ALTER TABLE invoice_settings ENABLE TRIGGER USER`);
    }
    await expect(issue(owner, { invoiceId: inv.invoiceId, amountPence: 100 })).rejects.toThrow(
      "Set the invoice details first.",
    );
  });

  describe("migration 0062 walls", () => {
    it("[P2-12] a credit note never changes or goes away, for any role; the worker sets its PDF once", async () => {
      const inv = await invoiced();
      const out = await issue(finance, { invoiceId: inv.invoiceId, amountPence: 500 });
      for (const change of [
        sql`UPDATE credit_notes SET total_pence = 1 WHERE id = ${out.id}`,
        sql`UPDATE credit_notes SET reason = 'A different reason entirely' WHERE id = ${out.id}`,
        sql`DELETE FROM credit_notes WHERE id = ${out.id}`,
        sql`TRUNCATE credit_notes CASCADE`,
      ]) {
        expect(await pgCode(() => db().execute(change))).toBeDefined();
      }
      const worker = systemScope("test: credit note pdf columns");
      const key = `credit-notes/${inv.shopId}/${out.id}.pdf`;
      await withScope(worker, (q) =>
        q.execute(
          sql`UPDATE credit_notes SET pdf_key = ${key}, pdf_ready_at = now() WHERE id = ${out.id}`,
        ),
      );
      // The same key again (a re-render) is fine; another key or time is not.
      await withScope(worker, (q) =>
        q.execute(
          sql`UPDATE credit_notes SET pdf_key = ${key}, pdf_ready_at = pdf_ready_at WHERE id = ${out.id}`,
        ),
      );
      expect(
        await pgCode(() =>
          withScope(worker, (q) =>
            q.execute(
              sql`UPDATE credit_notes SET pdf_key = 'credit-notes/x.pdf' WHERE id = ${out.id}`,
            ),
          ),
        ),
      ).toBe("42501");
      expect(
        await pgCode(() =>
          withScope(worker, (q) =>
            q.execute(sql`UPDATE credit_notes SET total_pence = 1 WHERE id = ${out.id}`),
          ),
        ),
      ).toBe("42501");
      expect(
        await pgCode(() =>
          withScope(finance, (q) =>
            q.execute(sql`UPDATE credit_notes SET pdf_key = ${key} WHERE id = ${out.id}`),
          ),
        ),
      ).toBe("42501");
    });

    it("[P2-12] the app role can't insert around the service: wrong number, shop, customer, issuer, VAT, date, or over the cap", async () => {
      const inv = await invoiced(1900);
      const otherShop = (await invoiced()).shopId;
      const [invoice] = await db().select().from(invoices).where(eq(invoices.id, inv.invoiceId));
      const supplier = JSON.stringify({
        name: "Moz Rewards Ltd",
        address: "2 Market Street, London, E1 6AN",
        companyNumber: "12345678",
      });
      const customer = JSON.stringify(invoice?.customer);
      const raw = (
        who: AdminScope,
        o: {
          seq?: number;
          shop?: string;
          cust?: string;
          by?: string;
          vat?: [number, number] | null;
          day?: ReturnType<typeof sql>;
          total?: number;
          sup?: string;
        },
      ) =>
        withScope(who, async (q) => {
          const r = await q.execute<{ last: number }>(sql`
            INSERT INTO credit_note_counter (year, last) VALUES (${year()}, 1)
            ON CONFLICT (year) DO UPDATE SET last = credit_note_counter.last + 1 RETURNING last`);
          const rows = (r as unknown as { rows?: { last: number }[] }).rows ?? r;
          const seq = o.seq ?? Number(rows[0]?.last);
          const total = o.total ?? 100;
          const vat = o.vat ?? null;
          await q.execute(sql`
            INSERT INTO credit_notes (id, number, year, seq, invoice_id, shop_id, issued_on, total_pence, net_pence,
                                      vat_pence, vat_rate_bps, reason, supplier, customer, issued_by)
            VALUES (${newId()}, ${creditNoteNumber(year(), seq)}, ${year()}, ${seq}, ${inv.invoiceId},
                    ${o.shop ?? inv.shopId}, ${o.day ?? sql`(now() AT TIME ZONE 'Europe/London')::date`},
                    ${total}, ${vat ? total - vat[0] : total}, ${vat ? vat[0] : null}, ${vat ? vat[1] : null},
                    'Charged for the wrong month', ${o.sup ?? supplier}::jsonb, ${o.cust ?? customer}::jsonb,
                    ${o.by ?? who.userId})`);
        });
      expect(await pgCode(() => raw(finance, { seq: 999_999 }))).toBe("42501");
      expect(await pgCode(() => raw(finance, { shop: otherShop }))).toBe("42501");
      expect(
        await pgCode(() => raw(finance, { cust: '{"legalName":"Someone Else","address":"x"}' })),
      ).toBe("42501");
      expect(await pgCode(() => raw(finance, { by: owner.userId }))).toBe("42501");
      expect(await pgCode(() => raw(finance, { vat: [17, 2000] }))).toBe("42501");
      expect(
        await pgCode(() =>
          raw(finance, { day: sql`(now() AT TIME ZONE 'Europe/London')::date - 1` }),
        ),
      ).toBeDefined();
      expect(
        await pgCode(() =>
          raw(finance, { sup: '{"name":"Not Us Ltd","address":"x","companyNumber":"87654321"}' }),
        ),
      ).toBe("42501");
      expect(await pgCode(() => raw(finance, { total: 1901 }))).toBe("23514");
      expect(await pgCode(() => raw(support, {}))).toBeDefined();
      // A REPEATABLE READ snapshot could miss a concurrent issuer's commit: refused.
      expect(
        await pgCode(() =>
          withScope(finance, async (q) => {
            await q.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
            return raw(finance, {});
          }),
        ),
      ).toBeDefined();
      // The service's path through the same wall works, so the refusals above are the walls, not the setup.
      await raw(finance, {});
      expect(await notesOf(inv.invoiceId)).toHaveLength(1);
    });

    it("[P5-14] the VAT amount must be the total's share at the rate, rounded as the app rounds it", async () => {
      await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
      const inv = await invoiced(29_900);
      const write = (total: number, vat: number) =>
        withScope(finance, async (q) => {
          const r = await q.execute<{ last: number }>(sql`
            INSERT INTO credit_note_counter (year, last) VALUES (${year()}, 1)
            ON CONFLICT (year) DO UPDATE SET last = credit_note_counter.last + 1 RETURNING last`);
          const rows = (r as unknown as { rows?: { last: number }[] }).rows ?? r;
          const seq = Number(rows[0]?.last);
          await q.execute(sql`
            INSERT INTO credit_notes (id, number, year, seq, invoice_id, shop_id, issued_on, total_pence, net_pence,
                                      vat_pence, vat_rate_bps, reason, supplier, customer, issued_by)
            SELECT ${newId()}, ${creditNoteNumber(year(), seq)}, ${year()}, ${seq}, i.id, i.shop_id,
                   (now() AT TIME ZONE 'Europe/London')::date, ${total}, ${total - vat}, ${vat}, i.vat_rate_bps,
                   'Charged for the wrong month', i.supplier, i.customer, ${finance.userId}
              FROM invoices i WHERE i.id = ${inv.invoiceId}`);
        });
      for (const [total, vat] of [
        [1200, 0],
        [1200, 199],
        [1200, 201],
        [1900, 316],
      ] as const)
        expect(await pgCode(() => write(total, vat)), `${total}/${vat}`).toBe("23514");
      expect(await notesOf(inv.invoiceId)).toHaveLength(0);
      // The app's own split passes for totals that round up, down and to no VAT at all.
      const totals = [1, 2, 3, 99, 1200, 1900, 4999];
      for (const total of totals) await write(total, vatSplit(total, 2000).vatPence);
      expect(await notesOf(inv.invoiceId)).toHaveLength(totals.length);
    });

    it("[P2-12] the year's counter moves by one, only with a credit note behind it", async () => {
      await invoiced();
      const before = await counterLast();
      expect(
        await pgCode(() =>
          withScope(finance, (q) =>
            q.execute(sql`UPDATE credit_note_counter SET last = last + 2 WHERE year = ${year()}`),
          ),
        ),
      ).toBe(before === 0 ? undefined : "42501");
      expect(
        await pgCode(() =>
          withScope(finance, (q) =>
            q.execute(sql`INSERT INTO credit_note_counter (year, last) VALUES (${year()}, 1)
                          ON CONFLICT (year) DO UPDATE SET last = credit_note_counter.last + 1`),
          ),
        ),
      ).toBe("23000");
      expect(
        await pgCode(() =>
          withScope(finance, (q) =>
            q.execute(sql`INSERT INTO credit_note_counter (year, last) VALUES (${year() + 1}, 1)`),
          ),
        ),
      ).toBe("42501");
      expect(await pgCode(() => db().execute(sql`DELETE FROM credit_note_counter`))).toBeDefined();
      expect(await counterLast()).toBe(before);
    });

    it("[P2-12] only admin owner/finance read credit notes; support, a shop's owner and the public see none", async () => {
      const inv = await invoiced();
      await issue(finance, { invoiceId: inv.invoiceId, amountPence: 100 });
      const count = async (scope: Parameters<typeof withScope>[0]) => {
        const r = await withScope(scope, (q) =>
          q.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM credit_notes WHERE invoice_id = ${inv.invoiceId}`,
          ),
        );
        const rows = (r as unknown as { rows?: { n: number }[] }).rows ?? r;
        return Number(rows[0]?.n);
      };
      expect(await count(owner)).toBe(1);
      expect(await count(finance)).toBe(1);
      expect(await count(support)).toBe(0);
      const shopOwner = await makeUser();
      await makeStaff(inv.shopId, shopOwner.id, "owner");
      expect(
        await count(mintShopScope({ userId: shopOwner.id, shopId: inv.shopId, role: "owner" })),
      ).toBe(0);
    });
  });

  describe("PDF and download", () => {
    const get = async (p: Principal | null, id: string) =>
      runAsPrincipal(p, () =>
        adminCreditNote(new Request(`http://localhost:3100/api/admin/credit-notes/${id}`), {
          params: Promise.resolve({ id }),
        }),
      );

    it("[P2-12] pdf:credit-note renders every legal field under the issuer; a producer that can't see it renders nothing", async () => {
      await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
      const inv = await invoiced(1900);
      const out = await issue(finance, {
        invoiceId: inv.invoiceId,
        amountPence: 1200,
        reason: "Charged for the wrong month",
      });
      expect(await renderCreditNoteJob({ creditNoteId: out.id }, support)).toEqual({
        creditNoteId: out.id,
        skipped: "not-visible",
      });
      const done = await renderCreditNoteJob({ creditNoteId: out.id }, finance);
      expect(done).toMatchObject({ creditNoteId: out.id });
      const key = `credit-notes/${inv.shopId}/${out.id}.pdf`;
      const text = await pdfPageText((await privateStorage.get(key))?.body ?? Buffer.alloc(0));
      for (const f of [
        "Credit note",
        out.number,
        inv.invoiceNumber,
        "Moz Rewards Ltd",
        "Company no. 12345678",
        "VAT no. GB123456789",
        "1 High Street, Camden, NW1 7JR",
        "Charged for the wrong month",
        "VAT at 20%",
        "£10.00",
        "£2.00",
        "£12.00",
      ]) {
        expect(text).toContain(f);
      }
      expect((await noteRow(out.id)).pdfKey).toBe(key);
      // A retry renders to the same key and keeps the first time.
      const first = (await noteRow(out.id)).pdfReadyAt;
      await renderCreditNoteJob({ creditNoteId: out.id }, owner);
      expect((await noteRow(out.id)).pdfReadyAt).toEqual(first);
    });

    it("[P2-12] admin download: 409 while prepared (one re-run), then a 60 s presigned attachment, audited; others refused", async () => {
      const inv = await invoiced();
      const out = await issue(finance, { invoiceId: inv.invoiceId, amountPence: 300 });
      const p = await principal(finance.userId);

      const waiting = await get(p, out.id);
      expect(waiting.status).toBe(409);
      expect(waiting.headers.get("Retry-After")).toBe("30");
      expect((await get(p, out.id)).status).toBe(409);
      const reruns = await db()
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(
            eq(outbox.jobName, "credit-note"),
            sql`${outbox.payload} -> 'data' ->> 'creditNoteId' = ${out.id}`,
          ),
        );
      expect(reruns).toHaveLength(2); // the issue's + one re-run

      await renderCreditNoteJob({ creditNoteId: out.id }, finance);
      const res = await get(p, out.id);
      expect(res.status).toBe(303);
      const location = res.headers.get("Location") ?? "";
      expect(location).toContain(`credit-notes/${inv.shopId}/${out.id}.pdf`);
      expect(location).toContain("X-Amz-Expires=60");
      expect(decodeURIComponent(location)).toContain(
        `attachment; filename="credit-note-${out.number}.pdf"`,
      );
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      const actions = (
        await db()
          .select({ action: auditLogs.action })
          .from(auditLogs)
          .where(eq(auditLogs.entityId, out.id))
      ).map((r) => r.action);
      expect(actions).toEqual(
        expect.arrayContaining(["credit_note.download_not_ready", "credit_note.download"]),
      );

      expect((await get(p, "not-a-uuid")).status).toBe(404);
      expect((await get(p, newId())).status).toBe(404);
      expect((await get(await principal(support.userId), out.id)).status).toBe(403);
      expect((await get(null, out.id)).status).toBe(401);
    });

    it("[P2-12] fix-qa-1212: JSON mode answers { url }; a failed PDF is FILE_FAILED; Try again (?retry=1) asks once", async () => {
      const inv = await invoiced();
      const out = await issue(finance, { invoiceId: inv.invoiceId, amountPence: 200 });
      const p = await principal(finance.userId);
      const fetchJson = (query = "") =>
        runAsPrincipal(p, () =>
          adminCreditNote(
            new Request(`http://localhost:3100/api/admin/credit-notes/${out.id}${query}`, {
              headers: { Accept: "application/json" },
            }),
            { params: Promise.resolve({ id: out.id }) },
          ),
        );
      const jobs = async () =>
        (
          await db()
            .select({ id: outbox.id })
            .from(outbox)
            .where(
              and(
                eq(outbox.jobName, "credit-note"),
                sql`${outbox.payload} -> 'data' ->> 'creditNoteId' = ${out.id}`,
              ),
            )
        ).length;
      await db().execute(sql`
        UPDATE outbox SET failed_at = now()
        WHERE job_name = 'credit-note' AND payload -> 'data' ->> 'creditNoteId' = ${out.id}`);
      const failed = await fetchJson();
      expect(failed.status).toBe(409);
      expect(await failed.json()).toEqual({
        error: { code: "FILE_FAILED", message: "Couldn’t prepare the file." },
      });
      expect(await jobs()).toBe(1);
      const retried = await fetchJson("?retry=1");
      expect(((await retried.json()) as { error: { code: string } }).error.code).toBe("NOT_READY");
      expect(await jobs()).toBe(2);
      await fetchJson("?retry=1");
      expect(await jobs()).toBe(2);

      await renderCreditNoteJob({ creditNoteId: out.id }, finance);
      const ready = await fetchJson();
      expect(ready.status).toBe(200);
      expect(ready.headers.get("Cache-Control")).toBe("private, no-store");
      expect(((await ready.json()) as { url: string }).url).toContain(
        `credit-notes/${inv.shopId}/${out.id}.pdf`,
      );
    });
  });
});
