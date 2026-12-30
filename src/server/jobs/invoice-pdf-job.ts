import "server-only";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { privateStorage } from "@/server/integrations/storage";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  claimInvoiceMail,
  invoiceMailJob,
  invoicePdfJob,
  invoicePdfKey,
  readInvoice,
  recordInvoicePdf,
} from "@/server/repos/invoices";
import { parseInvoiceDoc, renderInvoicePdf } from "./invoice-pdf";
import { writeOutbox } from "./outbox";

/** moz_worker's PDF-column write (UPDATE(pdf_key, pdf_ready_at, emailed_at) only) after the admin scope read. */
const PDF_SCOPE = systemScope("worker: record a rendered invoice PDF and queue its one mail");

export type InvoicePdfResult =
  | { invoiceId: string; bytes: number; mailQueued: boolean }
  | { invoiceId: string; skipped: "not-visible" | "malformed" | "other-job" };

/**
 * `pdf:invoice` (P2-09): renders an invoice to the private bucket at `invoices/<shopId>/<invoiceId>.pdf`. Runs under
 * the scope that wrote the outbox row: the admin owner/finance whose activation or renewal issued it (or whose
 * download found no file). An invoice that scope can't see (the admin was removed or lost the role before the job
 * ran) or malformed data ends the job without a retry; the admin download's "re-run PDF" path asks again.
 *
 * Then, in one system transaction, it claims the invoice's one mail (`emailed_at`, guarded in the UPDATE) and
 * writes `email:invoice-issued`: only the first successful run queues the mail. A retry renders the same bytes to
 * the same key. The invoice row and its number are never changed (0053 trigger).
 *
 * `pdf:invoice-intl` (IC-5) is the same job for an invoice not in pounds. Each name renders only its own kind: a
 * `pdf:invoice` row left by a release from before IC-5 prints nothing, and the next admin download asks under the right name.
 */
export async function renderInvoiceJob(
  { invoiceId }: { invoiceId: string },
  scope: TenantScope,
  job: ReturnType<typeof invoicePdfJob> = "invoice",
): Promise<InvoicePdfResult> {
  const row =
    scope.kind === "admin" && (scope.role === "owner" || scope.role === "finance")
      ? await readInvoice(scope, invoiceId)
      : null;
  if (!row) {
    log().info(
      { invoiceId, scope: scope.kind },
      "invoice pdf skipped: not visible to its producer",
    );
    return { invoiceId, skipped: "not-visible" };
  }
  if (invoicePdfJob(row.currency) !== job) {
    log().warn({ invoiceId, job }, "invoice pdf skipped: another job prints this currency");
    return { invoiceId, skipped: "other-job" };
  }
  const doc = parseInvoiceDoc(row);
  if (!doc) {
    log().warn({ invoiceId, shopId: row.shopId }, "invoice pdf skipped: malformed row");
    return { invoiceId, skipped: "malformed" };
  }
  const key = invoicePdfKey(row);
  const pdf = await renderInvoicePdf(doc);
  await privateStorage.put(key, pdf, "application/pdf");
  await recordInvoicePdf(PDF_SCOPE, invoiceId, key);
  const mailQueued = await transaction(PDF_SCOPE, async (tx) => {
    if (!(await claimInvoiceMail(PDF_SCOPE, tx, invoiceId))) return false;
    await writeOutbox(PDF_SCOPE, tx, "email", invoiceMailJob(row.currency), { invoiceId });
    return true;
  });
  return { invoiceId, bytes: pdf.length, mailQueued };
}
