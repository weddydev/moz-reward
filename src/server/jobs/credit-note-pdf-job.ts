import "server-only";
import { systemScope, type TenantScope } from "@/server/authz/scope";
import { privateStorage } from "@/server/integrations/storage";
import { log } from "@/server/log";
import {
  creditNotePdfJob,
  creditNotePdfKey,
  readCreditNote,
  recordCreditNotePdf,
} from "@/server/repos/credit-notes";
import { parseCreditNoteDoc, renderCreditNotePdf } from "./credit-note-pdf";

/** moz_worker's PDF-column write (UPDATE(pdf_key, pdf_ready_at) only; 0062 lets them be set once). */
const PDF_SCOPE = systemScope("worker: record a rendered credit note PDF");

export type CreditNotePdfResult =
  | { creditNoteId: string; bytes: number }
  | { creditNoteId: string; skipped: "not-visible" | "malformed" | "other-job" };

/**
 * `pdf:credit-note` (P2-12 step E, C-133): renders a credit note to the private bucket at
 * `credit-notes/<shopId>/<creditNoteId>.pdf`. Runs under the scope that wrote the outbox row: the admin
 * owner/finance who issued it (or whose download found no file). A credit note that scope can't see (the admin was
 * removed or lost the role first) or malformed data ends the job without a retry; the admin download asks again.
 * A retry renders the same bytes to the same key. No mail (C-133 asks for none; delivery is the admin download).
 * `pdf:credit-note-intl` (IC-5) is the same job for a credit note not in pounds; each name renders only its own kind.
 */
export async function renderCreditNoteJob(
  { creditNoteId }: { creditNoteId: string },
  scope: TenantScope,
  job: ReturnType<typeof creditNotePdfJob> = "credit-note",
): Promise<CreditNotePdfResult> {
  const row =
    scope.kind === "admin" && (scope.role === "owner" || scope.role === "finance")
      ? await readCreditNote(scope, creditNoteId)
      : null;
  if (!row) {
    log().info(
      { creditNoteId, scope: scope.kind },
      "credit note pdf skipped: not visible to its producer",
    );
    return { creditNoteId, skipped: "not-visible" };
  }
  if (creditNotePdfJob(row.currency) !== job) {
    log().warn({ creditNoteId, job }, "credit note pdf skipped: another job prints this currency");
    return { creditNoteId, skipped: "other-job" };
  }
  const doc = parseCreditNoteDoc(row);
  if (!doc) {
    log().warn({ creditNoteId, shopId: row.shopId }, "credit note pdf skipped: malformed row");
    return { creditNoteId, skipped: "malformed" };
  }
  const key = creditNotePdfKey(row);
  const pdf = await renderCreditNotePdf(doc);
  await privateStorage.put(key, pdf, "application/pdf");
  await recordCreditNotePdf(PDF_SCOPE, creditNoteId, key);
  return { creditNoteId, bytes: pdf.length };
}
