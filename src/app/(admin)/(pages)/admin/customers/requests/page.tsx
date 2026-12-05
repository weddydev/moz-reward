import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import {
  DATA_REQUEST_KIND,
  DATA_REQUEST_SOURCE,
  displayName,
} from "@/features/admin/customers/view";
import { formatDate } from "@/lib/format-date";
import { gateAdminRoute } from "@/server/portal/gate";
import { listPendingCustomerRequests } from "@/server/services/admin-customers";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Data requests" };
export const dynamic = "force-dynamic";

/**
 * Pending export and deletion requests by due date, overdue first (P2-13, COMPLIANCE §2.7 "one month"; plan §8).
 * Admin owner and support; the read is audited. Each row opens the customer's page, where the request is handled.
 */
export default async function AdminCustomerRequestsPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/customers/requests");
  const { items, capped } = await listPendingCustomerRequests(scope);
  const overdue = items.filter((r) => r.overdue).length;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <Link
        href="/admin/customers"
        className="hit-44 text-small inline-flex items-center gap-1 self-start font-semibold underline-offset-2 hover:underline"
      >
        <Icon icon={ArrowLeft} size={16} />
        Customers
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Data requests</h1>
        <p className="text-body text-ink-2">
          Export and deletion requests still waiting, the earliest due first. Each is due one month
          after it was asked for.
        </p>
      </div>
      {items.length === 0 ? (
        <div data-testid="requests-empty">
          <EmptyState
            title="Nothing waiting"
            message="Every export and deletion request is done."
          />
        </div>
      ) : (
        <Card className="flex flex-col gap-3 p-5" data-testid="requests-list">
          <p className="text-small text-ink-2" data-testid="requests-summary">
            {items.length} waiting{overdue > 0 ? `, ${String(overdue)} overdue` : ""}
            {capped ? ". Showing the first 200." : "."}
          </p>
          <ul className="flex flex-col divide-y divide-[var(--line)]">
            {items.map((r) => {
              const late = r.overdue;
              return (
                <li key={r.id} className="py-2 first:pt-0 last:pb-0" data-testid="pending-request">
                  <Link
                    href={`/admin/customers/${r.userId}`}
                    className="flex flex-col gap-0.5 rounded-sm underline-offset-2 hover:underline"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold [overflow-wrap:anywhere]">
                        {displayName(r.name)}
                      </span>
                      {r.memberId ? (
                        <span className="text-ink-2 font-mono">{r.memberId}</span>
                      ) : null}
                      <Badge tone={late ? "warning" : "neutral"}>
                        {late ? "Overdue" : "Pending"}
                      </Badge>
                    </span>
                    <span className="text-small text-ink-2">
                      {DATA_REQUEST_KIND[r.kind]} · {DATA_REQUEST_SOURCE[r.source]} · asked{" "}
                      {formatDate(r.requestedAt)} · due {formatDate(r.dueAt)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
