"use client";

import Link from "next/link";
import { EmptyState } from "@/components/ui/EmptyState";
import { type Column, Table } from "@/components/ui/Table";
import type { OverviewApplicationRow } from "./view";

/**
 * The newest pending applications on the admin Overview (screen 19; owner, support, finance). Rows hold only the
 * business, town, plan and date (no applicant contact details); each opens its review page.
 */
const COLUMNS: ReadonlyArray<Column<OverviewApplicationRow>> = [
  {
    key: "business",
    header: "Business",
    cell: (r) => (
      <Link
        href={`/admin/applications/${r.id}`}
        className="font-semibold [overflow-wrap:anywhere] underline underline-offset-2"
      >
        {r.business}
      </Link>
    ),
  },
  { key: "town", header: "Town", cell: (r) => r.town },
  { key: "plan", header: "Plan", cell: (r) => r.plan },
  { key: "applied", header: "Applied", cell: (r) => r.applied, align: "right" },
];

export function OverviewApplications({
  rows,
}: {
  rows: readonly OverviewApplicationRow[];
}): React.JSX.Element {
  return (
    <Table
      caption="Newest applications waiting for review"
      columns={COLUMNS}
      rows={rows}
      rowKey={(r) => r.id}
      empty={<EmptyState title="No applications waiting" message="New applications show here." />}
    />
  );
}
