"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { type Column, Table } from "@/components/ui/Table";
import { useHydrated } from "@/lib/use-hydrated";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/use-media-query";
import type { OverviewApplicationRow } from "./view";

/**
 * The newest pending applications on the admin Overview (screen 19; owner, support, finance). Rows hold only the
 * business, town, plan and date (no applicant contact details); each opens its review page. Below lg each is a
 * card link, like the Shops list (P2-C close D2).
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
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const hydrated = useHydrated();
  const empty = (
    <EmptyState title="No applications waiting" message="New applications show here." />
  );
  if (desktop) {
    return (
      <Table
        caption="Newest applications waiting for review"
        captionHidden
        columns={COLUMNS}
        rows={rows}
        rowKey={(r) => r.id}
        empty={empty}
      />
    );
  }
  if (rows.length === 0) return empty;
  // The server can't know the width: inert until hydrated, so a press on a card before the table replaces it isn't
  // lost (KI-321).
  return (
    <ul
      aria-label="Newest applications waiting for review"
      className="flex flex-col gap-3"
      inert={!hydrated}
      data-hydrating={hydrated ? undefined : ""}
    >
      {rows.map((r) => (
        <li key={r.id}>
          <Link href={`/admin/applications/${r.id}`} className="pressable block rounded-[24px]">
            <Card className="flex items-center gap-3 p-4">
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="font-semibold [overflow-wrap:anywhere]">{r.business}</span>
                <span className="text-small text-ink-2 [overflow-wrap:anywhere]">
                  {r.town} · {r.plan} · {r.applied}
                </span>
              </span>
              <Icon icon={ChevronRight} className="text-ink-2 shrink-0" />
            </Card>
          </Link>
        </li>
      ))}
    </ul>
  );
}
