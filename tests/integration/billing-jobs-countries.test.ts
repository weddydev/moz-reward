import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CountryCode } from "@/lib/countries";
import { newId } from "@/lib/id";
import { currencyOf } from "@/lib/money";
import { storeStepUpGrant } from "@/server/auth/step-up";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import type { AdminScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { creditNotes, invoices, outbox } from "@/server/db/schema";
import { privateStorage } from "@/server/integrations/storage";
import { sendInvoiceIssued } from "@/server/jobs/billing-mail";
import { renderCreditNoteJob } from "@/server/jobs/credit-note-pdf-job";
import { HANDLERS } from "@/server/jobs/handlers";
import { renderInvoiceJob } from "@/server/jobs/invoice-pdf-job";
import { recordRenewal } from "@/server/services/billing";
import { issueCreditNote } from "@/server/services/credit-notes";
import {
  activate,
  activation,
  admin,
  IP,
  makeApplication,
  setSettings,
  today,
} from "../support/billing";
import { latestEmailTo } from "../support/mailpit";
import { pdfPageText } from "../support/pdf-render";
import { ensureBucket } from "../support/storage";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

const { GET: adminInvoice } = await import("@/app/api/admin/invoices/[id]/route");
const { GET: adminCreditNote } = await import("@/app/api/admin/credit-notes/[id]/route");

/** IC-5 (docs/plans/countries.md, release 2 step E; H1, M3): PDF and mail jobs of bills outside the UK. */

/** ₹200,000: over the 10,000,000 minor units every amount was once held to. */
const LAKH_2 = 20_000_000;

beforeAll(async () => {
  await ensureBucket();
});

describe("[IC-5] billing PDFs and mails in the shop's currency", () => {
  let owner: AdminScope;

  beforeEach(async () => {
    vi.stubEnv("SHOP_COUNTRIES", "SA,IN,PK");
    owner = await admin("owner");
    // VAT-registered: nothing of it may show abroad.
    await setSettings({ vatRegistered: true, vatNumber: "GB123456789", vatRateBps: 2000 });
  });

  async function approve(country: CountryCode, amountPence: number, taxNumber?: string) {
    const app = await makeApplication({ country });
    const done = await activate(
      owner,
      activation(app.id, {
        ...(taxNumber ? { taxNumber } : {}),
        payment: {
          amountPence,
          method: "bank_transfer",
          reference: null,
          paidOn: today(),
          shownCurrency: currencyOf(country),
        },
      }),
    );
    return { ...done, email: app.email };
  }
  async function credit(invoiceId: string, amountPence: number, country: CountryCode) {
    const sessionId = `sess-${newId()}`;
    await storeStepUpGrant({ sessionId, userId: owner.userId, invoiceId, purpose: "credit-note" });
    return issueCreditNote(
      owner,
      { invoiceId, amountPence, reason: "Wrong plan", shownCurrency: currencyOf(country) },
      { sessionId, ip: IP },
    );
  }
  const invoiceRow = async (id: string) =>
    (await db().select().from(invoices).where(eq(invoices.id, id)))[0];
  const noteRow = async (id: string) =>
    (await db().select().from(creditNotes).where(eq(creditNotes.id, id)))[0];
  const jobsOf = async (...ids: string[]) =>
    (
      await db()
        .select({ queue: outbox.queue, job: outbox.jobName })
        .from(outbox)
        .where(
          and(
            inArray(outbox.queue, ["pdf", "email"]),
            sql`coalesce(${outbox.payload} -> 'data' ->> 'invoiceId', ${outbox.payload} -> 'data' ->> 'creditNoteId') IN (${sql.join(
              ids.map((i) => sql`${i}`),
              sql`, `,
            )})`,
          ),
        )
        .orderBy(outbox.createdAt, outbox.id)
    ).map((r) => `${r.queue}:${r.job}`);
  const stored = async (key: string) => (await privateStorage.get(key))?.body ?? null;
  const textOf = async (key: string) => pdfPageText((await stored(key)) ?? Buffer.alloc(0));

  it("[IC-5] a ₹200,000 invoice and its credit note get a PDF in rupees and the invoice its one mail, no UK VAT anywhere", async () => {
    const a = await approve("IN", LAKH_2);
    expect(await jobsOf(a.invoiceId)).toEqual(["pdf:invoice-intl"]);
    expect(await renderInvoiceJob({ invoiceId: a.invoiceId }, owner, "invoice-intl")).toMatchObject(
      {
        mailQueued: true,
      },
    );
    const key = `invoices/${a.shopId}/${a.invoiceId}-INR.pdf`;
    expect((await invoiceRow(a.invoiceId))?.pdfKey).toBe(key);
    const text = await textOf(key);
    expect(text).toContain("INR 200,000.00");
    expect(text).not.toMatch(/£|VAT no\.|VAT at|GB123456789/);
    expect(await jobsOf(a.invoiceId)).toEqual(["pdf:invoice-intl", "email:invoice-issued-intl"]);

    expect(await sendInvoiceIssued(a.invoiceId)).toBe("sent");
    const mail = await latestEmailTo(a.email);
    expect(mail.text).toMatch(/INR\s200,000\.00/);
    expect(`${mail.subject} ${mail.text}`).not.toMatch(/£|₹|VAT/);

    const note = await credit(a.invoiceId, LAKH_2, "IN");
    expect(await jobsOf(note.id)).toEqual(["pdf:credit-note-intl"]);
    await renderCreditNoteJob({ creditNoteId: note.id }, owner, "credit-note-intl");
    const noteKey = `credit-notes/${a.shopId}/${note.id}-INR.pdf`;
    expect((await noteRow(note.id))?.pdfKey).toBe(noteKey);
    const noteText = await textOf(noteKey);
    expect(noteText).toContain("INR 200,000.00");
    expect(noteText).not.toMatch(/£|VAT no\.|VAT at|GB123456789/);
  });

  it("[IC-5] the worker's own handlers know the three new names: PDF, mail and credit note, with the shop's tax number", async () => {
    const a = await approve("IN", 125_050, "27AAPFU0939F1ZV");
    const job = {} as never;
    const ctx = { scope: owner } as never;
    await HANDLERS.pdf["invoice-intl"]({ invoiceId: a.invoiceId }, job, ctx);
    const text = await textOf(`invoices/${a.shopId}/${a.invoiceId}-INR.pdf`);
    expect(text).toContain("INR 1,250.50");
    expect(text).toContain("Tax no. 27AAPFU0939F1ZV");

    await HANDLERS.email["invoice-issued-intl"]({ invoiceId: a.invoiceId }, job, ctx);
    expect((await invoiceRow(a.invoiceId))?.emailedAt).not.toBeNull();
    const mail = await latestEmailTo(a.email);
    expect(mail.text).toMatch(/INR\s1,250\.50/);
    expect(`${mail.subject} ${mail.text}`).not.toContain("27AAPFU0939F1ZV");

    const note = await credit(a.invoiceId, 5_000, "IN");
    await HANDLERS.pdf["credit-note-intl"]({ creditNoteId: note.id }, job, ctx);
    const noteText = await textOf(`credit-notes/${a.shopId}/${note.id}-INR.pdf`);
    expect(noteText).toContain("INR 50.00");
    expect(noteText).toContain("Tax no. 27AAPFU0939F1ZV");
  });

  it("[IC-5] a renewal abroad queues the new PDF job, one in the UK the old one", async () => {
    for (const [country, job] of [
      ["PK", "pdf:invoice-intl"],
      ["GB", "pdf:invoice"],
    ] as const) {
      const { shopId } = await approve(country, 1900);
      const renewed = await recordRenewal(owner, {
        shopId,
        requestId: newId(),
        months: 1,
        payment: {
          amountPence: 1900,
          method: "card",
          reference: null,
          paidOn: today(),
          shownCurrency: currencyOf(country),
        },
        ip: IP,
      });
      expect(await jobsOf(renewed.invoiceId), country).toEqual([job]);
    }
  });

  it("[IC-5] H1: the old jobs on a rupee invoice and its credit note print nothing, leave no key and send nothing", async () => {
    const a = await approve("IN", 125_050);
    const note = await credit(a.invoiceId, 5_000, "IN");
    expect(await renderInvoiceJob({ invoiceId: a.invoiceId }, owner)).toEqual({
      invoiceId: a.invoiceId,
      skipped: "other-job",
    });
    expect(await renderCreditNoteJob({ creditNoteId: note.id }, owner)).toEqual({
      creditNoteId: note.id,
      skipped: "other-job",
    });
    expect(await invoiceRow(a.invoiceId)).toMatchObject({ pdfKey: null, emailedAt: null });
    expect((await noteRow(note.id))?.pdfKey).toBeNull();
    for (const base of [
      `invoices/${a.shopId}/${a.invoiceId}`,
      `credit-notes/${a.shopId}/${note.id}`,
    ]) {
      expect(await stored(`${base}.pdf`)).toBeNull();
      expect(await stored(`${base}-INR.pdf`)).toBeNull();
    }
    expect(await jobsOf(a.invoiceId)).toEqual(["pdf:invoice-intl"]);
  });

  it("[IC-5] the UK keeps its job names, keys and mail; the new jobs leave a pound invoice alone", async () => {
    const a = await approve("GB", 1900);
    const note = await credit(a.invoiceId, 1900, "GB");
    expect(await renderInvoiceJob({ invoiceId: a.invoiceId }, owner, "invoice-intl")).toMatchObject(
      {
        skipped: "other-job",
      },
    );
    expect(
      await renderCreditNoteJob({ creditNoteId: note.id }, owner, "credit-note-intl"),
    ).toMatchObject({ skipped: "other-job" });
    await renderInvoiceJob({ invoiceId: a.invoiceId }, owner, "invoice");
    await renderCreditNoteJob({ creditNoteId: note.id }, owner, "credit-note");
    expect((await invoiceRow(a.invoiceId))?.pdfKey).toBe(`invoices/${a.shopId}/${a.invoiceId}.pdf`);
    expect((await noteRow(note.id))?.pdfKey).toBe(`credit-notes/${a.shopId}/${note.id}.pdf`);
    expect(await jobsOf(a.invoiceId)).toEqual(["pdf:invoice", "email:invoice-issued"]);
    expect(await jobsOf(note.id)).toEqual(["pdf:credit-note"]);
  });

  it("[IC-5] the downloads ask for the new jobs, follow the currency's key and see their failed job", async () => {
    const a = await approve("SA", 50_000);
    const note = await credit(a.invoiceId, 50_000, "SA");
    const p = await loadPrincipal({
      userId: owner.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    const params = (id: string) => ({ params: Promise.resolve({ id }) });
    const get = (what: "invoices" | "credit-notes", id: string) =>
      runAsPrincipal(p, () =>
        (what === "invoices" ? adminInvoice : adminCreditNote)(
          new Request(`http://localhost:3100/api/admin/${what}/${id}`),
          params(id),
        ),
      );
    expect((await get("invoices", a.invoiceId)).status).toBe(409);
    expect((await get("credit-notes", note.id)).status).toBe(409);
    expect(await jobsOf(a.invoiceId)).toEqual(["pdf:invoice-intl", "pdf:invoice-intl"]);
    expect(await jobsOf(note.id)).toEqual(["pdf:credit-note-intl", "pdf:credit-note-intl"]);

    await db().execute(sql`UPDATE outbox SET failed_at = now(), dispatched_at = now()
      WHERE coalesce(payload -> 'data' ->> 'invoiceId', payload -> 'data' ->> 'creditNoteId')
            IN (${a.invoiceId}, ${note.id})`);
    for (const res of [await get("invoices", a.invoiceId), await get("credit-notes", note.id)]) {
      expect(await res.json()).toMatchObject({ error: { code: "FILE_FAILED" } });
    }

    await renderInvoiceJob({ invoiceId: a.invoiceId }, owner, "invoice-intl");
    await renderCreditNoteJob({ creditNoteId: note.id }, owner, "credit-note-intl");
    const ready = await get("invoices", a.invoiceId);
    expect(ready.status).toBe(303);
    expect(ready.headers.get("Location")).toContain(`${a.invoiceId}-SAR.pdf`);
    expect((await get("credit-notes", note.id)).headers.get("Location")).toContain(
      `${note.id}-SAR.pdf`,
    );
  });
});
