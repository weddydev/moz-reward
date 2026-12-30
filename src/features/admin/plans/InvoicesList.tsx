"use client";

import { Download } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { type Column, Table } from "@/components/ui/Table";
import { FileDownloadButton } from "@/features/files/FileDownloadButton";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { CreditNoteButton } from "./CreditNotes";
import type { InvoiceRowView } from "./rows";

/**
 * The latest invoices with their PDFs (admin owner/finance); a PDF still being made says so, and the button asks again;
 * one whose job failed for good says so and offers Try again (fix-qa-1212).
 */
export function InvoicesList({ invoices }: { invoices: InvoiceRowView[] }): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  // fix-qa-1212 Admin 1: fetched in the page (no JSON in a tab); a failed PDF offers Try again.
  const link = (r: InvoiceRowView): React.JSX.Element => (
    <FileDownloadButton
      href={`/api/admin/invoices/${r.id}`}
      ariaLabel={`Download invoice ${r.number} (PDF)`}
      testId="invoice-download"
      retry
    >
      <Icon icon={Download} size={16} />
      {r.pdfReady ? "PDF" : "PDF (preparing)"}
    </FileDownloadButton>
  );
  const columns: ReadonlyArray<Column<InvoiceRowView>> = [
    {
      key: "number",
      header: "Invoice",
      width: "9rem",
      cell: (r) => <span className="font-mono">{r.number}</span>,
    },
    {
      key: "shop",
      header: "Shop",
      width: "35%",
      cell: (r) => <span className="block truncate">{r.shop}</span>,
    },
    { key: "issued", header: "Issued", width: "8rem", cell: (r) => r.issued },
    {
      key: "amount",
      header: "Amount",
      width: "7rem",
      numeric: true,
      align: "right",
      cell: (r) => r.amount,
    },
    { key: "pdf", header: "Download", width: "10rem", cell: link },
    // P2-12 (C-133): owner/finance correct an invoice with a credit note.
    {
      key: "credit",
      header: "Correct",
      width: "9rem",
      cell: (r) => <CreditNoteButton invoice={r} />,
    },
  ];
  const empty = <EmptyState title="No invoices yet" message="Each recorded payment issues one." />;
  return (
    <SettingsCard title="Invoices" description="The latest 50, newest first." testId="invoices">
      {invoices.length === 0 ? (
        empty
      ) : desktop ? (
        <Table
          caption="Latest invoices"
          columns={columns}
          rows={invoices}
          rowKey={(r) => r.id}
          rowAttrs={(r) => ({ "data-testid": "invoice-row", "data-invoice-id": r.id })}
          empty={empty}
        />
      ) : (
        // The server can't know the width, so a desktop gets these cards until React swaps in the table: inert until
        // hydrated, so a press on a card before that waits for the live layout instead of being lost (KI-321).
        <ul
          aria-label="Latest invoices"
          className="flex flex-col gap-3"
          inert={!hydrated}
          data-hydrating={hydrated ? undefined : ""}
        >
          {invoices.map((r) => (
            <li
              key={r.id}
              className="border-line flex flex-col gap-1 border-b pb-3 last:border-b-0 last:pb-0"
              data-testid="invoice-row"
              data-invoice-id={r.id}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{r.number}</span>
                <span className="tabular-nums">{r.amount}</span>
              </div>
              <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                {r.shop} · {r.issued}
              </span>
              <div className="flex flex-wrap items-center gap-4">
                {link(r)}
                <CreditNoteButton invoice={r} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}
