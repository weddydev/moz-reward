import { planStanding } from "@/features/admin/billing-view";
import { parsePlanFilter, parsePlansPage } from "@/features/admin/params";
import { type CreditNoteRowView, CreditNotesList } from "@/features/admin/plans/CreditNotes";
import { InvoiceSettingsCard } from "@/features/admin/plans/InvoiceSettingsCard";
import { InvoicesList } from "@/features/admin/plans/InvoicesList";
import { PlanPricesCard } from "@/features/admin/plans/PlanPricesCard";
import { PlansBoard } from "@/features/admin/plans/PlansBoard";
import type { InvoiceRowView, PlanRowView } from "@/features/admin/plans/rows";
import { formatDay } from "@/lib/billing";
import { formatDateTime } from "@/lib/format-date";
import { currencyOf, formatMoney } from "@/lib/money";
import { londonDate } from "@/lib/time";
import { gateAdminRoute } from "@/server/portal/gate";
import { readPlansPage } from "@/server/services/billing";
import { readCreditNotesPage } from "@/server/services/credit-notes";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Plans & payments" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Plans & payments (P2-09, PRODUCT §15–16): admin owner and finance. Every shop's plan with its standing and the
 * renewal panel, the latest invoices with their PDFs (each can be corrected by a credit note, P2-12), the latest
 * credit notes, the supplier's invoice details and the prices outside the UK (IC-5; admin owner edits both,
 * finance reads; H2). One audited read (M6). The filter and page come from the URL as untrusted text.
 */
export default async function AdminPlansPage({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<React.JSX.Element> {
  const { scope, role } = await gateAdminRoute("/admin/plans");
  const query = await searchParams;
  const type = parsePlanFilter(query["type"]);
  const pageNo = parsePlansPage(query["page"]);
  const today = londonDate(new Date());
  const page = await readPlansPage(scope, { type, page: pageNo });
  // P2-12 (C-133): its own audited read (entity credit_note).
  const notes: CreditNoteRowView[] = (await readCreditNotesPage(scope)).map((n) => ({
    id: n.id,
    number: n.number,
    invoiceNumber: n.invoiceNumber,
    shop: n.shopName,
    issued: formatDay(n.issuedOn),
    amount: formatMoney(n.totalPence, n.currency),
    pdfReady: n.pdfReady,
  }));

  const plans: PlanRowView[] = page.plans.map((p) => ({
    shopId: p.shopId,
    shop: p.shopName,
    code: p.shopCode,
    currency: currencyOf(p.country),
    type: p.type,
    starts: formatDay(p.startsOn),
    expires: p.expiresOn ? formatDay(p.expiresOn) : null,
    expiresOn: p.expiresOn,
    standing: planStanding(p.type, p.expiresOn, p.shopStatus, today),
    renewable: p.type === "monthly" && p.shopStatus !== "closed",
  }));
  const invoices: InvoiceRowView[] = page.invoices.map((i) => ({
    id: i.id,
    number: i.number,
    shop: i.shopName,
    issued: formatDay(i.issuedOn),
    amount: formatMoney(i.totalPence, i.currency),
    currency: i.currency,
    pdfReady: i.pdfReady,
  }));
  const settings = page.settings
    ? {
        supplierName: page.settings.supplierName,
        supplierAddress: page.settings.supplierAddress,
        companyNumber: page.settings.companyNumber,
        vatRegistered: page.settings.vatRegistered,
        vatNumber: page.settings.vatNumber,
        vatRateBps: page.settings.vatRateBps,
        updated: formatDateTime(page.settings.updatedAt),
      }
    : null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Plans &amp; payments</h1>
        <p className="text-body text-ink-2">
          Shop plans, renewal payments and invoices. Payments are recorded by hand once received.
        </p>
      </div>
      <PlansBoard
        filter={type ?? "all"}
        plans={plans}
        page={pageNo}
        hasMore={page.hasMore}
        today={today}
        prices={page.prices}
      />
      {/* Full width: five invoice columns don't fit half of a 1440 content area. */}
      <InvoicesList invoices={invoices} />
      <CreditNotesList notes={notes} />
      <InvoiceSettingsCard settings={settings} canEdit={role === "owner"} />
      <PlanPricesCard prices={page.prices} canEdit={role === "owner"} />
    </div>
  );
}
