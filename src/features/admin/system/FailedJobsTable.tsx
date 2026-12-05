"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { type Column, Table } from "@/components/ui/Table";
import { toast } from "@/components/ui/Toast";
import { networkErrorMessage } from "@/features/auth/network";
import { failedJobAction } from "./actions";
import type { FailedJobView } from "./ops-view";

/**
 * Failed jobs on the System page (P2-15 step D): every dead letter, newest first, with Retry (only a `failed` row
 * whose data wasn't erased) and Discard (only a `failed` row). The worker does the rest; the row shows "Retrying"
 * until the job reports back.
 */
export function FailedJobsTable({
  rows,
  olderHref,
}: {
  rows: ReadonlyArray<FailedJobView>;
  olderHref: string | null;
}): React.JSX.Element {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (row: FailedJobView, action: "retry" | "discard"): Promise<void> => {
    setBusy(`${row.id}:${action}`);
    try {
      const res = await failedJobAction({ failedJobId: row.id, action });
      if (!res.ok) {
        toast(res.error.message, "error");
      } else {
        toast(action === "retry" ? `Retrying ${row.job}.` : `${row.job} discarded.`, "success");
      }
      router.refresh();
    } catch {
      toast(networkErrorMessage(), "error");
    } finally {
      setBusy(null);
    }
  };

  const columns: ReadonlyArray<Column<FailedJobView>> = [
    {
      key: "job",
      header: "Job",
      cell: (r) => (
        // A floor on the column: at 320 the table scrolls sideways rather than breaking the name every few letters.
        <span className="flex min-w-48 flex-col gap-1">
          <span className="font-semibold [overflow-wrap:anywhere]">{r.job}</span>
          <span className="text-small text-ink-2 [overflow-wrap:anywhere]">{r.error}</span>
          {r.note ? <span className="text-small text-ink-2">{r.note}</span> : null}
        </span>
      ),
    },
    { key: "failedAt", header: "Failed", cell: (r) => r.failedAt },
    {
      key: "attempts",
      header: "Attempts",
      align: "right",
      numeric: true,
      cell: (r) =>
        r.retries > 0 ? `${String(r.attempts)} (${String(r.retries)} retried)` : r.attempts,
    },
    {
      key: "status",
      header: "Status",
      cell: (r) => (
        <span data-testid="failed-job-status">
          <Badge tone={r.tone}>{r.statusLabel}</Badge>
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      cell: (r) =>
        r.canDiscard ? (
          <span className="flex justify-end gap-2">
            {r.canRetry ? (
              <Button
                variant="orbit"
                size={46}
                loading={busy === `${r.id}:retry`}
                disabled={busy !== null}
                onClick={() => void act(r, "retry")}
                data-testid="failed-job-retry"
              >
                Retry
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size={46}
              loading={busy === `${r.id}:discard`}
              disabled={busy !== null}
              onClick={() => void act(r, "discard")}
              data-testid="failed-job-discard"
            >
              Discard
            </Button>
          </span>
        ) : (
          <span className="text-small text-ink-2">–</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-2" data-testid="failed-jobs">
      <Table
        caption="Failed jobs"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty={<p className="text-small text-ink-2 p-4">No failed jobs. Nothing to retry.</p>}
      />
      {olderHref ? (
        <a
          className="text-small pressable hit-44 self-end font-semibold underline underline-offset-2"
          href={olderHref}
        >
          Older failed jobs
        </a>
      ) : null}
    </div>
  );
}
