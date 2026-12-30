import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ShopId } from "@/lib/brand";
import { tenantScopeFromOutbox } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { applications, invoices, outbox, shops, staffInvites } from "@/server/db/schema";
import { sendTemplate } from "@/server/emails/send";
import { env } from "@/server/env";
import { privateStorage } from "@/server/integrations/storage";
import { confirmationProps } from "@/server/jobs/application-received";
import {
  invoiceMailUrl,
  sendApplicationRejected,
  sendShopActivated,
} from "@/server/jobs/billing-mail";
import { invoicePdfKey } from "@/server/repos/invoices";

/**
 * Test-only (APP_ENV=test): the worker's `email:application-received` for E2E, which runs no worker (and the web
 * process has no system pool). Sends the same template with the same props (`confirmationProps`) for the email's
 * newest unconfirmed application and stamps it, as the job does; the job itself is covered by
 * tests/integration/registration.test.ts.
 */
export async function sendPendingApplicationMail(email: string): Promise<boolean> {
  const [row] = await db()
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.email, email.trim().toLowerCase()),
        isNull(applications.confirmationSentAt),
      ),
    )
    .orderBy(desc(applications.createdAt))
    .limit(1);
  if (!row) return false;
  await sendTemplate(
    "application-received",
    row.email,
    confirmationProps({
      ownerName: row.payload.ownerName,
      businessName: row.businessName,
      plan: row.plan,
    }),
  );
  await db()
    .update(applications)
    .set({ confirmationSentAt: new Date() })
    .where(eq(applications.id, row.id));
  return true;
}

/** The stub the E2E "PDF" is (pdfkit never loads in the web process; invoice-pdf.test.ts renders the real one). */
export const STUB_INVOICE_PDF = Buffer.from(
  "%PDF-1.7\n% Moz Rewards E2E stub invoice\n%%EOF\n",
  "latin1",
);

const P2_09_JOBS = ["shop-activated", "application-rejected", "invoice", "invoice-intl"] as const;

/**
 * Test-only (APP_ENV=test): the worker's side of an activation or a rejection for E2E (P2-09), which runs no
 * worker. For the application's undispatched outbox rows: `email:shop-activated` and `email:application-rejected`
 * run their real job functions under the scope that wrote the row (`tenantScopeFromOutbox`, as the worker does:
 * the activation mail mints and audits a fresh invite token); `pdf:invoice` stores a stub PDF at the invoice's key,
 * records it and claims the one mail, then sends `invoice-issued` with the job's own props (the web process has no
 * system pool for `sendInvoiceIssued`). Each row is then marked done. Returns the jobs it ran, in order.
 */
export async function runApplicationJobs(applicationId: string): Promise<string[]> {
  const [app] = await db()
    .select({ id: applications.id, shopId: applications.shopId })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!app) return [];
  const inviteIds = app.shopId
    ? (
        await db()
          .select({ id: staffInvites.id })
          .from(staffInvites)
          .where(eq(staffInvites.shopId, app.shopId))
      ).map((r) => r.id)
    : [];
  const invoiceRows = app.shopId
    ? await db()
        .select({ id: invoices.id, shopId: invoices.shopId, currency: invoices.currency })
        .from(invoices)
        .where(eq(invoices.shopId, app.shopId))
    : [];
  const rows = await db()
    .select()
    .from(outbox)
    .where(
      and(
        inArray(outbox.queue, ["email", "pdf"]),
        inArray(outbox.jobName, [...P2_09_JOBS]),
        isNull(outbox.dispatchedAt),
      ),
    )
    .orderBy(asc(outbox.createdAt), asc(outbox.id));
  const ran: string[] = [];
  for (const row of rows) {
    const data = (row.payload as { data: Record<string, string> }).data;
    const mine =
      data["applicationId"] === applicationId ||
      inviteIds.includes(data["inviteId"] ?? "") ||
      invoiceRows.some((i) => i.id === data["invoiceId"]);
    if (!mine) continue;
    const scope = tenantScopeFromOutbox(row);
    if (!scope) throw new Error(`runApplicationJobs: no scope on outbox row ${row.id}`);
    if (row.jobName === "shop-activated") {
      await sendShopActivated(scope, data["inviteId"] ?? "");
    } else if (row.jobName === "application-rejected") {
      await sendApplicationRejected(scope, applicationId);
    } else {
      const invoice = invoiceRows.find((i) => i.id === data["invoiceId"]);
      if (!invoice) continue;
      await privateStorage.put(invoicePdfKey(invoice), STUB_INVOICE_PDF, "application/pdf");
      await db()
        .update(invoices)
        .set({
          pdfKey: invoicePdfKey(invoice),
          pdfReadyAt: sql`coalesce(${invoices.pdfReadyAt}, now())`,
        })
        .where(eq(invoices.id, invoice.id));
      // The one mail, claimed as `claimInvoiceMail` does (only while emailed_at is empty).
      const [claimed] = await db()
        .update(invoices)
        .set({ emailedAt: sql`now()` })
        .where(and(eq(invoices.id, invoice.id), isNull(invoices.emailedAt)))
        .returning({
          number: invoices.number,
          totalPence: invoices.totalPence,
          issuedOn: invoices.issuedOn,
          billingEmail: invoices.billingEmail,
        });
      if (claimed) {
        const [shop] = await db()
          .select({ name: shops.name, tradingName: shops.tradingName })
          .from(shops)
          .where(eq(shops.id, invoice.shopId as ShopId));
        await sendTemplate("invoice-issued", claimed.billingEmail, {
          shopName: shop?.tradingName ?? shop?.name ?? "",
          invoiceNumber: claimed.number,
          amountPence: claimed.totalPence,
          currency: invoice.currency,
          issuedOn: claimed.issuedOn,
          url: invoiceMailUrl(env().APP_URL, invoice.shopId, invoice.id),
        });
      }
    }
    await db()
      .update(outbox)
      .set({ dispatchedAt: sql`now()`, completedAt: sql`now()` })
      .where(eq(outbox.id, row.id));
    ran.push(`${row.queue}:${row.jobName}`);
  }
  return ran;
}
