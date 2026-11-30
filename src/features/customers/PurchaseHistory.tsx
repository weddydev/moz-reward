"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { type Column, Table } from "@/components/ui/Table";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";

/** One approved visit, formatted on the server (UK date, £, gold). */
export type PurchaseLineView = {
  id: string;
  date: string;
  iso: string;
  items: string;
  amount: string;
  gold: string;
};

const COLUMNS: ReadonlyArray<Column<PurchaseLineView>> = [
  {
    key: "date",
    header: "Date",
    width: "8rem",
    cell: (l) => <time dateTime={l.iso}>{l.date}</time>,
  },
  { key: "items", header: "Items", cell: (l) => l.items },
  {
    key: "amount",
    header: "Amount",
    width: "7rem",
    numeric: true,
    align: "right",
    cell: (l) => l.amount,
  },
  {
    key: "gold",
    header: "Gold",
    width: "6rem",
    numeric: true,
    align: "right",
    cell: (l) => l.gold,
  },
];

/**
 * The member's approved visits at this shop, newest first (P2-03, reference d16 "Purchase history"): a table from
 * 1024 px, a list below (four columns don't fit a phone).
 */
export function PurchaseHistory({
  name,
  lines,
}: {
  name: string;
  lines: readonly PurchaseLineView[];
}): React.JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const empty = (
    <EmptyState title="No visits yet" message="Approved visits show here, newest first." />
  );
  if (!desktop) {
    if (lines.length === 0) return <div data-testid="customer-history">{empty}</div>;
    return (
      <ul
        aria-label={`${name}: purchase history`}
        className="divide-line flex flex-col divide-y"
        data-testid="customer-history"
      >
        {lines.map((l) => (
          <li
            key={l.id}
            className="flex items-start justify-between gap-3 py-3"
            data-testid="customer-history-row"
          >
            <div className="flex min-w-0 flex-col">
              <time dateTime={l.iso} className="font-semibold">
                {l.date}
              </time>
              <span className="text-small text-ink-2 break-words">{l.items}</span>
            </div>
            <div className="flex shrink-0 flex-col items-end tabular-nums">
              <span className="font-semibold">{l.gold} gold</span>
              <span className="text-small text-ink-2">{l.amount}</span>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div data-testid="customer-history">
      <Table
        caption={`${name}: purchase history`}
        columns={COLUMNS}
        rows={lines}
        rowKey={(l) => l.id}
        rowAttrs={() => ({ "data-testid": "customer-history-row" })}
        empty={empty}
      />
    </div>
  );
}
